import { execute, withTransaction } from './db.js'
import { crearApronte, ensureAprontesSchema } from './aprontes.js'
import { isValidCedulaUy } from './utils.js'

const estados = new Set(['pedido', 'pendiente de pedir', 'entrega a cuenta', 'en taller', 'listo para entregar'])
let schemaReady = false

export async function ensurePedidosMotosSchema() {
  if (schemaReady) return
  await execute(`CREATE TABLE IF NOT EXISTS pedidos_motos (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    fecha DATE NOT NULL,
    moto VARCHAR(255) NOT NULL,
    cliente VARCHAR(255) NOT NULL,
    celular VARCHAR(50) NULL,
    comentarios TEXT NULL,
    vendedor VARCHAR(255) NULL,
    estado VARCHAR(30) NOT NULL,
    fecha_entrega DATE NULL,
    apronte_id BIGINT NULL,
    cliente_id BIGINT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_pedidos_motos_fecha (fecha),
    INDEX idx_pedidos_motos_estado (estado),
    INDEX idx_pedidos_motos_apronte (apronte_id)
  )`)
  schemaReady = true
}

function texto(value, max) {
  return String(value ?? '').trim().slice(0, max)
}

function fecha(value, required = false) {
  const raw = String(value ?? '').trim()
  if (!raw && !required) return null
  const date = new Date(`${raw}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    throw new Error('Fecha invalida')
  }
  return raw
}

function normalizar(data) {
  const estado = texto(data.estado, 30).toLowerCase()
  if (!estados.has(estado)) throw new Error('Estado de pedido invalido')
  const moto = texto(data.moto, 255)
  const cliente = texto(data.cliente, 255)
  if (!moto || !cliente) throw new Error('La moto y el cliente son obligatorios')
  return {
    fecha: fecha(data.fecha, true),
    moto,
    cliente,
    celular: texto(data.celular, 50),
    comentarios: texto(data.comentarios, 4000),
    vendedor: texto(data.vendedor, 255),
    estado,
    fecha_entrega: fecha(data.fecha_entrega)
  }
}

export async function listarPedidosMotos() {
  await ensurePedidosMotosSchema()
  return execute(`SELECT *, DATEDIFF(CURDATE(), fecha) AS dias_desde_fecha
    FROM pedidos_motos ORDER BY fecha DESC, id DESC`)
}

export async function guardarPedidoMoto(data = {}) {
  await ensurePedidosMotosSchema()
  const pedido = normalizar(data)
  const id = data.id == null ? null : Number(data.id)
  if (id !== null && (!Number.isInteger(id) || id <= 0)) throw new Error('ID de pedido invalido')
  if (data.nuevo_apronte) {
    if (!isValidCedulaUy(data.nuevo_apronte.cedula)) throw new Error('Cédula o RUT del apronte inválido')
    await ensureAprontesSchema()
  }

  return withTransaction(async (conn) => {
    if (id) {
      const [rows] = await conn.execute('SELECT id FROM pedidos_motos WHERE id = ? FOR UPDATE', [id])
      if (!rows.length) throw new Error('Pedido no encontrado')
    }

    let apronteId = data.apronte_id ? Number(data.apronte_id) : null
    if (data.nuevo_apronte) {
      if (pedido.estado !== 'en taller' || apronteId) throw new Error('Selecciona un apronte existente o crea uno nuevo')
      const created = await crearApronte({ ...data.nuevo_apronte, actor: data.actor }, conn)
      apronteId = created.apronteId
    }
    if (apronteId !== null && (!Number.isInteger(apronteId) || apronteId <= 0)) throw new Error('Apronte invalido')
    if (pedido.estado === 'en taller' && !apronteId) throw new Error('Debes asignar un apronte y su cliente para enviar el pedido a taller')

    let clienteId = null
    if (apronteId) {
      const [rows] = await conn.execute('SELECT id, cliente_id, nombre, telefono FROM aprontes WHERE id = ? FOR UPDATE', [apronteId])
      if (!rows[0] || !rows[0].cliente_id) throw new Error('El apronte debe existir y tener un cliente asignado')
      clienteId = Number(rows[0].cliente_id)
      pedido.cliente = String(rows[0].nombre || pedido.cliente)
      pedido.celular = String(rows[0].telefono || pedido.celular)
    }

    const values = [pedido.fecha, pedido.moto, pedido.cliente, pedido.celular, pedido.comentarios, pedido.vendedor,
      pedido.estado, pedido.fecha_entrega, apronteId, clienteId]
    if (id) {
      await conn.execute(`UPDATE pedidos_motos SET fecha = ?, moto = ?, cliente = ?, celular = ?, comentarios = ?,
        vendedor = ?, estado = ?, fecha_entrega = ?, apronte_id = ?, cliente_id = ? WHERE id = ?`, [...values, id])
      return { ok: true, id }
    }
    const [result] = await conn.execute(`INSERT INTO pedidos_motos
      (fecha, moto, cliente, celular, comentarios, vendedor, estado, fecha_entrega, apronte_id, cliente_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, values)
    return { ok: true, id: Number(result.insertId) }
  })
}

export async function borrarPedidoMoto(data = {}) {
  await ensurePedidosMotosSchema()
  const id = Number(data.id)
  if (!Number.isInteger(id) || id <= 0) throw new Error('ID de pedido invalido')
  const result = await execute('DELETE FROM pedidos_motos WHERE id = ?', [id])
  if (!result.affectedRows) throw new Error('Pedido no encontrado')
  return { ok: true }
}
