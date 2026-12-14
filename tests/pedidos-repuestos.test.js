import test from 'node:test'
import assert from 'node:assert/strict'
import { getPool } from '../db.js'
import { listarPedidosRepuestos, crearPedidoRepuestos, actualizarPedidoRepuestos, actualizarEstadoPedidoRepuestos } from '../pedidos-repuestos.js'

process.env.MYSQL_HOST = 'test'
process.env.MYSQL_USER = 'test'
process.env.MYSQL_DATABASE = 'test'
const pool = getPool()
const pedidos = new Map()
const items = new Map()
let migrated = false
let nextId = 1

pool.execute = async (sql, params = []) => {
  if (sql.includes('CREATE TABLE')) return [{ affectedRows: 0 }]
  if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return [[{ total: 0 }]]
  if (sql.includes('ALTER TABLE')) { migrated = true; return [{ affectedRows: 0 }] }
  if (sql.includes('FROM pedidos_repuestos_items')) {
    return [params.flatMap((id) => (items.get(id) || []).map((item) => ({ ...item, pedido_id: id })))]
  }
  if (sql.includes('FROM pedidos_repuestos')) return [[...pedidos.values()]]
  if (sql.startsWith('UPDATE pedidos_repuestos SET estado = ?, fecha_encargado')) {
    const row = pedidos.get(params[2])
    if (!row) return [{ affectedRows: 0 }]
    row.estado = params[0]
    row.fecha_encargado = params[1]
    return [{ affectedRows: 1 }]
  }
  if (sql.startsWith('UPDATE pedidos_repuestos SET estado = ?')) {
    const row = pedidos.get(params[2])
    if (!row) return [{ affectedRows: 0 }]
    row.estado = params[0]
    return [{ affectedRows: 1 }]
  }
  throw new Error(`Consulta no prevista: ${sql}`)
}

pool.getConnection = async () => ({
  async beginTransaction() {},
  async commit() {},
  async rollback() {},
  release() {},
  async execute(sql, params = []) {
    if (sql.includes('INSERT INTO pedidos_repuestos (')) {
      const id = nextId++
      pedidos.set(id, { id, cliente: params[0], proveedor: params[1], telefono_cliente: params[2],
        fecha_consulta: params[3], fecha_aviso: params[4], fecha_pedido: params[5],
        fecha_encargado: params[6], estado: params[7], notas: params[8] })
      return [{ insertId: id }]
    }
    if (sql.includes('INSERT INTO pedidos_repuestos_items')) {
      const [id, descripcion, disponibilidad, precio_proveedor, precio_publico, estado] = params
      items.set(id, [...(items.get(id) || []), { id: 1, descripcion, disponibilidad, precio_proveedor, precio_publico, estado }])
      return [{ insertId: 1 }]
    }
    if (sql.startsWith('SELECT fecha_encargado')) {
      const row = pedidos.get(params[0])
      return [row ? [{ fecha_encargado: row.fecha_encargado }] : []]
    }
    if (sql.startsWith('UPDATE pedidos_repuestos')) {
      const row = pedidos.get(params[9])
      Object.assign(row, { fecha_encargado: params[6], estado: params[7] })
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('DELETE FROM pedidos_repuestos_items')) {
      items.delete(params[0])
      return [{ affectedRows: 1 }]
    }
    throw new Error(`Consulta no prevista: ${sql}`)
  }
})

const base = { cliente: 'Ana', telefono_cliente: '099 123 456', fecha_pedido: '2026-12-01',
  estado: 'sin_respuesta', items: [{ descripcion: 'Filtro' }] }

test('migra la tabla existente y guarda y lista sin respuesta', async () => {
  const { id } = await crearPedidoRepuestos(base)
  assert.equal(migrated, true)
  const rows = await listarPedidosRepuestos()
  assert.equal(rows[0].id, id)
  assert.equal(rows[0].estado, 'sin_respuesta')
  assert.equal(rows[0].fecha_encargado, '')
  assert.equal(rows[0].items[0].descripcion, 'Filtro')
})

test('encargado exige fecha valida al crear, editar o cambiar estado', async () => {
  await assert.rejects(crearPedidoRepuestos({ ...base, estado: 'encargado' }), /fecha de encargado/i)
  await assert.rejects(crearPedidoRepuestos({ ...base, estado: 'encargado', fecha_encargado: '2026-02-30' }), /fecha/i)
  await assert.rejects(actualizarPedidoRepuestos({ ...base, id: 1, estado: 'encargado' }), /fecha de encargado/i)
  await assert.rejects(actualizarEstadoPedidoRepuestos({ id: 1, estado: 'encargado' }), /fecha de encargado/i)
  await actualizarEstadoPedidoRepuestos({ id: 1, estado: 'encargado', fecha_encargado: '2026-12-09' })
  assert.equal((await listarPedidosRepuestos())[0].fecha_encargado, '2026-12-09')
  await actualizarPedidoRepuestos({ ...base, id: 1, estado: 'encargado' })
  assert.equal(pedidos.get(1).fecha_encargado, '2026-12-09')
  await actualizarPedidoRepuestos({ ...base, id: 1, estado: 'encargado', fecha_encargado: '2026-12-10' })
  assert.equal(pedidos.get(1).fecha_encargado, '2026-12-10')
  await actualizarEstadoPedidoRepuestos({ id: 1, estado: 'sin_respuesta' })
  assert.equal(pedidos.get(1).fecha_encargado, '2026-12-10')
  const { id } = await crearPedidoRepuestos({ ...base, estado: 'encargado', fecha_encargado: '2026-12-11' })
  assert.equal(pedidos.get(id).fecha_encargado, '2026-12-11')
})
