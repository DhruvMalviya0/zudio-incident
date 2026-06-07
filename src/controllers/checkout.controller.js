const pool = require('../db')

const checkout = async (req, res) => {
  // Acquire a dedicated client from the pool to handle the transaction safely
  const client = await pool.connect()

  try {
    const userId = req.user.userId
    const { items, couponCode, shippingAddress } = req.body

    // items should be an array of { productId, quantity }
    if (!items || items.length === 0) {
      client.release()
      return res.status(400).json({ error: 'Cart is empty' })
    }

    if (!shippingAddress) {
      client.release()
      return res.status(400).json({ error: 'Shipping address is required' })
    }

    // Start database transaction
    await client.query('BEGIN')

    let totalAmount = 0
    const cartItems = []

    // 1. Fetch, validate, and track item totals
    for (const item of items) {
      const productResult = await client.query(
        'SELECT id, name, price, stock FROM products WHERE id = $1',
        [item.productId]
      )

      if (productResult.rows.length === 0) {
        await client.query('ROLLBACK')
        client.release()
        return res.status(404).json({ error: `Product ${item.productId} not found` })
      }

      const product = productResult.rows[0]

      if (product.stock < item.quantity) {
        await client.query('ROLLBACK')
        client.release()
        return res.status(400).json({ error: `Insufficient stock for ${product.name}` })
      }

      totalAmount += parseFloat(product.price) * item.quantity
      cartItems.push({ ...item, product })
    }

    let discount = 0

    // 2. Fix Double Discount: Handle coupon verification atomically
    if (couponCode) {
      const couponResult = await client.query(
        'UPDATE coupons SET used = true WHERE code = $1 AND used = false AND expires_at > NOW() RETURNING discount_amount',
        [couponCode]
      )

      if (couponResult.rows.length === 0) {
        await client.query('ROLLBACK')
        client.release()
        return res.status(400).json({ error: 'Invalid or expired coupon' })
      }

      discount = parseFloat(couponResult.rows[0].discount_amount)
    }

    // Deduct discount from total
    totalAmount = Math.max(0, totalAmount - discount)

    // 3. Create the single order record
    const orderResult = await client.query(
      'INSERT INTO orders (user_id, total_amount, discount, shipping_address, status) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [userId, totalAmount, discount, shippingAddress, 'pending']
    )
    const order = orderResult.rows[0]

    // 4. Insert order items and atomically decrement stock within the transaction
    for (const item of cartItems) {
      // Insert item log
      await client.query(
        'INSERT INTO order_items (order_id, product_id, product_name, product_price, quantity, unit_price) VALUES ($1, $2, $3, $4, $5, $6)',
        [order.id, item.productId, item.product.name, item.product.price, item.quantity, item.product.price]
      )

      // Fix Stock Decrement: Ensure stock never goes negative by appending "AND stock >= $1"
      const stockUpdateResult = await client.query(
        'UPDATE products SET stock = stock - $1 WHERE id = $2 AND stock >= $1 RETURNING stock',
        [item.quantity, item.productId]
      )

      // If no row was updated, someone else bought the stock in a racing thread
      if (stockUpdateResult.rows.length === 0) {
        throw new Error(`Inventory race condition caught: Insufficient stock for ${item.product.name}`)
      }
    }

    // Everything checks out perfectly. Commit all database actions at once.
    await client.query('COMMIT')
    client.release()

    return res.status(201).json({
      message: 'Order placed successfully',
      order,
      discount,
    })

  } catch (err) {
    // Fail-safe: Any single error rolls back the entire execution block cleanly
    await client.query('ROLLBACK')
    client.release()
    console.error('checkout error:', err.message)
    res.status(500).json({ error: 'Checkout failed' })
  }
}

module.exports = { checkout }