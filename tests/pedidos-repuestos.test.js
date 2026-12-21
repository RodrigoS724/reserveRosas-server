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
const migrated = new Set()
let nextId = 1
let today = '2026-12-20'
let now = `${today} 10:00:00`

pool.execute = async (sql, params = []) => {
  assert.equal((sql.match(/\?/g) || []).length, params.length)
  if (sql.includes('CREATE TABLE')) return [{ affectedRows: 0 }]
  if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return [[{ total: 0 }]]
  if (sql.includes('ALTER TABLE')) {
    migrated.add(sql.includes('fecha_estado') ? 'fecha_estado' : 'fecha_encargado')
    return [{ affectedRows: 0 }]
  }
  if (sql.includes('FROM pedidos_repuestos_items')) {
    return [params.flatMap((id) => (items.get(id) || []).map((item) => ({ ...item, pedido_id: id })))]
  }
  if (sql.includes('FROM pedidos_repuestos')) return [[...pedidos.values()]]
  if (sql.startsWith('UPDATE pedidos_repuestos SET')) {
    const row = pedidos.get(params[9])
    if (!row) return [{ affectedRows: 0 }]
    const estado = params[8]
    if (row.estado !== estado) {
      if (estado === 'consultado') row.fecha_consulta = today
      if (estado === 'avisado') row.fecha_aviso = today
      if (estado === 'encargado') row.fecha_encargado = params[6] || today
      row.fecha_estado = now
    }
    row.estado = estado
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
    assert.equal((sql.match(/\?/g) || []).length, params.length)
    if (sql.includes('INSERT INTO pedidos_repuestos (')) {
      const id = nextId++
      pedidos.set(id, { id, cliente: params[0], proveedor: params[1], telefono_cliente: params[2],
        fecha_consulta: params[3] === 'consultado' ? params[4] || today : params[5],
        fecha_aviso: params[6] === 'avisado' ? params[7] || today : params[8],
        fecha_pedido: params[9],
        fecha_encargado: params[10] === 'encargado' ? params[11] || today : params[12],
        estado: params[13], notas: params[14], fecha_estado: now })
      return [{ insertId: id }]
    }
    if (sql.includes('INSERT INTO pedidos_repuestos_items')) {
      const [id, descripcion, disponibilidad, precio_proveedor, precio_publico, estado] = params
      items.set(id, [...(items.get(id) || []), { id: 1, descripcion, disponibilidad, precio_proveedor, precio_publico, estado }])
      return [{ insertId: 1 }]
    }
    if (sql.startsWith('SELECT estado, fecha_encargado')) {
      const row = pedidos.get(params[0])
      return [row ? [{ estado: row.estado, fecha_encargado: row.fecha_encargado }] : []]
    }
    if (sql.startsWith('UPDATE pedidos_repuestos')) {
      const row = pedidos.get(params[16])
      Object.assign(row, {
        fecha_consulta: params[3] && params[4] === 'consultado' ? today : params[5],
        fecha_aviso: params[6] && params[7] === 'avisado' ? today : params[8],
        fecha_encargado: params[10] && params[11] === 'encargado' ? today : params[12],
        fecha_estado: params[13] ? now : row.fecha_estado,
        estado: params[14]
      })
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
  assert.deepEqual(migrated, new Set(['fecha_encargado', 'fecha_estado']))
  const rows = await listarPedidosRepuestos()
  assert.equal(rows[0].id, id)
  assert.equal(rows[0].estado, 'sin_respuesta')
  assert.equal(rows[0].fecha_encargado, '')
  assert.equal(rows[0].items[0].descripcion, 'Filtro')
})

test('registra automaticamente las fechas de estado y conserva fechas editadas', async () => {
  await assert.rejects(crearPedidoRepuestos({ ...base, estado: 'encargado', fecha_encargado: '2026-02-30' }), /fecha/i)
  const { id } = await crearPedidoRepuestos({ ...base, estado: 'encargado' })
  assert.equal(pedidos.get(id).fecha_encargado, today)
  assert.equal(pedidos.get(id).fecha_estado, now)
  today = '2026-12-21'
  now = `${today} 11:00:00`
  await actualizarEstadoPedidoRepuestos({ id, estado: 'consultado' })
  assert.equal(pedidos.get(id).fecha_consulta, today)
  assert.equal(pedidos.get(id).fecha_estado, now)
  await actualizarPedidoRepuestos({ ...base, id, estado: 'avisado', fecha_encargado: '2026-12-10' })
  assert.equal(pedidos.get(id).fecha_aviso, today)
  assert.equal(pedidos.get(id).fecha_encargado, '2026-12-10')
  today = '2026-12-22'
  now = `${today} 12:00:00`
  await actualizarPedidoRepuestos({ ...base, id, estado: 'avisado', fecha_aviso: '2026-12-21' })
  assert.equal(pedidos.get(id).fecha_estado, '2026-12-21 11:00:00')
  assert.equal(pedidos.get(id).fecha_aviso, '2026-12-21')
  await actualizarEstadoPedidoRepuestos({ id, estado: 'encargado' })
  assert.equal(pedidos.get(id).fecha_encargado, today)
  await actualizarEstadoPedidoRepuestos({ id, estado: 'finalizado' })
  const pedido = (await listarPedidosRepuestos()).find((row) => row.id === id)
  assert.equal(pedido.estado, 'finalizado')
  assert.equal(pedido.fecha_estado, now)
  await actualizarEstadoPedidoRepuestos({ id, estado: 'pendiente' })
  assert.equal(pedidos.get(id).estado, 'pendiente')
})

test('registra transiciones en ambas formas de editar sin cambiar fechas al repetir estado', async () => {
  const { id } = await crearPedidoRepuestos({ ...base, estado: 'consultado', fecha_consulta: '2026-12-01' })
  assert.equal(pedidos.get(id).fecha_consulta, '2026-12-01')
  await actualizarEstadoPedidoRepuestos({ id, estado: 'avisado' })
  assert.equal(pedidos.get(id).fecha_aviso, today)
  const fechaEstado = pedidos.get(id).fecha_estado
  today = '2026-12-23'
  now = `${today} 09:00:00`
  await actualizarEstadoPedidoRepuestos({ id, estado: 'avisado' })
  assert.equal(pedidos.get(id).fecha_aviso, '2026-12-22')
  assert.equal(pedidos.get(id).fecha_estado, fechaEstado)
  await actualizarPedidoRepuestos({ ...base, id, estado: 'consultado', fecha_consulta: '2026-12-01' })
  assert.equal(pedidos.get(id).fecha_consulta, today)
  assert.equal(pedidos.get(id).fecha_estado, now)
  await actualizarPedidoRepuestos({ ...base, id, estado: 'finalizado' })
  assert.equal(pedidos.get(id).estado, 'finalizado')
  await assert.rejects(actualizarEstadoPedidoRepuestos({ id: 999, estado: 'finalizado' }), /no encontrado/i)
  await assert.rejects(actualizarPedidoRepuestos({ ...base, id: 999, estado: 'finalizado' }), /no encontrado/i)
})
