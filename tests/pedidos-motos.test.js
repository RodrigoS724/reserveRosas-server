import test from 'node:test'
import assert from 'node:assert/strict'
import { getPool } from '../db.js'
import { guardarPedidoMoto } from '../pedidos-motos.js'
import { borrarApronte } from '../aprontes.js'

process.env.MYSQL_HOST = 'test'
process.env.MYSQL_USER = 'test'
process.env.MYSQL_DATABASE = 'test'
const pool = getPool()
const pedidos = []
const aprontes = [{ id: 1, cliente_id: 4, nombre: 'Cliente existente', telefono: '099111111' }]
let failInsert = false

pool.execute = async (sql) => {
  if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return [[{ total: 1 }]]
  if (sql.includes('CREATE TABLE') || sql.includes('INSERT IGNORE')) return [{ affectedRows: 1 }]
  throw new Error(`Consulta no prevista: ${sql}`)
}

pool.getConnection = async () => {
  let pendingApronte = null
  let pendingPedido = null
  return {
    async beginTransaction() {},
    async commit() {
      if (pendingApronte) aprontes.push(pendingApronte)
      if (pendingPedido) pedidos.push(pendingPedido)
    },
    async rollback() { pendingApronte = null; pendingPedido = null },
    release() {},
    async execute(sql, params = []) {
      if (sql.includes('SELECT id FROM pedidos_motos WHERE id')) return [pedidos.some((p) => p.id === params[0]) ? [{ id: params[0] }] : []]
      if (sql.includes('SELECT id, cliente_id, nombre, telefono FROM aprontes')) {
        const row = [pendingApronte, ...aprontes].find((a) => a && a.id === params[0])
        return [row ? [row] : []]
      }
      if (sql.includes('SELECT id FROM aprontes WHERE id')) return [[{ id: params[0] }]]
      if (sql.includes('SELECT id FROM pedidos_motos WHERE apronte_id')) {
        return [pedidos.filter((p) => p.apronte_id === params[0])]
      }
      if (sql.includes('DELETE FROM aprontes')) return [{ affectedRows: 1 }]
      if (sql.includes('SELECT cupo FROM horarios_aprontes')) return [[{ cupo: 1 }]]
      if (sql.includes('SELECT COUNT(*) AS total FROM aprontes')) return [[{ total: 0 }]]
      if (sql.includes('SELECT id FROM clientes WHERE cedula')) return [[]]
      if (sql.includes('INSERT INTO clientes')) return [{ insertId: 5 }]
      if (sql.includes('SELECT cod FROM vehiculo_cod')) return [[]]
      if (sql.includes('INSERT INTO vehiculo_cod')) return [{ insertId: 6 }]
      if (sql.includes('INSERT INTO vehiculos_cliente')) return [{ insertId: 7 }]
      if (sql.includes('SELECT id FROM dt_estado_apronte')) return [[{ id: 1 }]]
      if (sql.includes('INSERT INTO aprontes')) {
        pendingApronte = { id: 2, cliente_id: params[0], nombre: params[3], telefono: params[6] }
        return [{ insertId: 2 }]
      }
      if (sql.includes('INSERT INTO vehiculo_eventos')) return [{ insertId: 1 }]
      if (sql.includes('INSERT INTO pedidos_motos')) {
        if (failInsert) throw new Error('Error guardando pedido')
        pendingPedido = { id: pedidos.length + 1, fecha: params[0], estado: params[6], apronte_id: params[8], cliente_id: params[9], cliente: params[2] }
        return [{ insertId: pendingPedido.id }]
      }
      if (sql.includes('UPDATE pedidos_motos')) {
        const row = pedidos.find((p) => p.id === params[10])
        Object.assign(row, { fecha: params[0], estado: params[6], apronte_id: params[8], cliente_id: params[9], cliente: params[2] })
        return [{ affectedRows: 1 }]
      }
      throw new Error(`Consulta no prevista: ${sql}`)
    }
  }
}

const pedido = {
  fecha: '2099-01-05', moto: 'Moto', cliente: 'Cliente', celular: '099111111',
  comentarios: 'Consultar', vendedor: 'Vendedor', estado: 'en taller'
}

test('valida fechas y estados; permite pedidos fuera de taller sin apronte', async () => {
  await assert.rejects(guardarPedidoMoto({ ...pedido, fecha: '2099-02-30' }), /Fecha invalida/)
  await assert.rejects(guardarPedidoMoto({ ...pedido, estado: 'desconocido' }), /Estado de pedido invalido/)
  await guardarPedidoMoto({ ...pedido, estado: 'pedido' })
  assert.equal(pedidos[0].apronte_id, null)
  await assert.rejects(guardarPedidoMoto({ ...pedido, id: pedidos[0].id }), /asignar un apronte/)
  await guardarPedidoMoto({ ...pedido, id: pedidos[0].id, apronte_id: 1 })
  assert.equal(pedidos[0].cliente_id, 4)
})

test('en taller exige apronte y vincula su cliente', async () => {
  await assert.rejects(guardarPedidoMoto(pedido), /asignar un apronte/)
  await guardarPedidoMoto({ ...pedido, apronte_id: 1 })
  assert.equal(pedidos[1].cliente_id, 4)
  assert.equal(pedidos[1].cliente, 'Cliente existente')
  await assert.rejects(borrarApronte({ id: 1 }), /vinculado/)
})

test('crear apronte y pedido es atomico', async () => {
  const nuevo_apronte = {
    cedula: '12345672', nombre: 'Nuevo cliente', telefono: '099222222', localidad: 'Centro',
    marca: 'Marca', modelo: 'Modelo', factura: '1', fecha: '2099-01-05', hora: '10:00'
  }
  failInsert = true
  await assert.rejects(guardarPedidoMoto({ ...pedido, nuevo_apronte }), /Error guardando pedido/)
  assert.equal(aprontes.length, 1)
  failInsert = false
  await guardarPedidoMoto({ ...pedido, nuevo_apronte })
  assert.equal(aprontes.length, 2)
  assert.equal(pedidos[2].apronte_id, 2)
  assert.equal(pedidos[2].cliente_id, 5)
  assert.equal(pedidos[2].cliente, 'Nuevo cliente')
})
