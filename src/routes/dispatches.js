import { Router } from 'express';
import { db } from '../db.js';
import { authMiddleware, requireRole } from '../auth.js';

const router = Router();

// Admin: list all dispatches with optional status filter
router.get('/', [authMiddleware, requireRole('admin')], (req, res) => {
  const { status, limit = 100 } = req.query;
  const wheres = [];
  const params = [];

  if (status) {
    if (status === 'active') {
      wheres.push("d.status IN ('assigned','picked_up','on_way')");
    } else {
      wheres.push('d.status = ?');
      params.push(status);
    }
  }

  const whereSql = wheres.length ? 'WHERE ' + wheres.join(' AND ') : '';
  const sql = `
    SELECT 
      d.*,
      o.customer_name,
      o.customer_phone,
      o.delivery_address,
      o.delivery_lat,
      o.delivery_lng,
      o.total,
      o.pickup_day,
      c.name AS courier_name,
      c.lat AS courier_lat,
      c.lng AS courier_lng
    FROM dispatches d
    JOIN orders o ON o.id = d.order_id
    LEFT JOIN couriers c ON c.id = d.courier_id
    ${whereSql}
    ORDER BY d.created_at DESC
    LIMIT ?
  `;
  const rows = db.prepare(sql).all(...params, Number(limit) || 100);
  res.json({ dispatches: rows });
});

// Admin: get single dispatch with full details
router.get('/:id', [authMiddleware, requireRole('admin')], (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'bad_id', message: 'ID inválido' });
  }
  const row = db.prepare(`
    SELECT 
      d.*,
      o.customer_name,
      o.customer_phone,
      o.delivery_address,
      o.delivery_lat,
      o.delivery_lng,
      o.total,
      o.pickup_day,
      o.items_json,
      o.combos_json,
      o.notes,
      c.name AS courier_name,
      c.phone AS courier_phone,
      c.lat AS courier_lat,
      c.lng AS courier_lng,
      c.base_fare_cents,
      c.price_per_km_cents
    FROM dispatches d
    JOIN orders o ON o.id = d.order_id
    LEFT JOIN couriers c ON c.id = d.courier_id
    WHERE d.id = ?
  `).get(id);
  
  if (!row) return res.status(404).json({ error: 'not_found', message: 'Reparto no encontrado' });
  
  // Get dispatch log
  const log = db.prepare('SELECT * FROM dispatch_log WHERE dispatch_id = ? ORDER BY created_at ASC').all(id);
  
  res.json({ dispatch: row, log });
});

export default router;