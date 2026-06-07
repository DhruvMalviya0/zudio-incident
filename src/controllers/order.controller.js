const pool = require('../db')

// get all orders for the logged in user — Fixed N+1 Query bug using a JOIN
const getOrderHistory = async (req, res) => {
  try {
    const userId = req.user.userId

    // Fetch all contextually linked data in a single SQL round-trip
    const query = `
      SELECT 
        o.id AS order_id, 
        o.total_amount, 
        o.discount, 
        o.shipping_address, 
        o.status, 
        o.created_at,
        oi.id AS item_id,
        oi.product_id,
        oi.product_name,
        oi.product_price,
        oi.quantity,
        oi.unit_price,
        p.image_url
      FROM orders o
      LEFT JOIN order_items oi ON oi.order_id = o.id
      LEFT JOIN products p ON p.id = oi.product_id
      WHERE o.user_id = $1
      ORDER BY o.created_at DESC
    `

    const result = await pool.query(query, [userId])
    
    // Efficiently format the flat table rows into structured nested objects
    const ordersMap = {}

    result.rows.forEach(row => {
      // If we haven't seen this order ID yet, initialize its entry
      if (!ordersMap[row.order_id]) {
        ordersMap[row.order_id] = {
          id: row.order_id,
          total_amount: row.total_amount,
          discount: row.discount,
          shipping_address: row.shipping_address,
          status: row.status,
          created_at: row.created_at,
          items: []
        }
      }

      // Append item arrays if order items are linked to the row entry
      if (row.item_id) {
        ordersMap[row.order_id].items.push({
          id: row.item_id,
          order_id: row.order_id,
          product_id: row.product_id,
          product_name: row.product_name,
          product_price: row.product_price,
          quantity: row.quantity,
          unit_price: row.unit_price,
          product: {
            id: row.product_id,
            name: row.product_name,
            price: row.product_price,
            image_url: row.image_url
          }
        })
      }
    })

    // Transform map collection into an indexed object response array matching standard client structures
    res.json({ orders: Object.values(ordersMap) })
  } catch (err) {
    console.error('getOrderHistory error:', err.message)
    res.status(500).json({ error: 'Failed to fetch order history' })
  }
}

// update order status — admin only
const updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params
    const { status } = req.body

    const validStatuses = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled']
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid status value' })
    }

    const result = await pool.query(
      'UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [status, id]
    )

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' })
    }

    res.json({ message: 'Order status updated', order: result.rows[0] })
  } catch (err) {
    console.error('updateOrderStatus error:', err.message)
    res.status(500).json({ error: 'Failed to update order status' })
  }
}

module.exports = { getOrderHistory, updateOrderStatus }