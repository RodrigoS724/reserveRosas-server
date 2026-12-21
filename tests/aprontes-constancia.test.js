import test from 'node:test'
import assert from 'node:assert/strict'
import { getPool } from '../db.js'
import { crearApronte, actualizarApronte } from '../aprontes.js'

process.env.MYSQL_HOST = 'test'
process.env.MYSQL_USER = 'test'
process.env.MYSQL_DATABASE = 'test'

const pool = getPool()
const migraciones = []
let registro
pool.execute = async (sql, params = []) => {
  if (sql.includes('IS_NULLABLE')) {
    return [[{ is_nullable: 'NO', column_type: params[0] === 'hora' ? 'varchar(10)' : 'int' }]]
  }
  if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return [[{ total: params[1] === 'constancia_entrega' ? 0 : 1 }]]
  if (sql.includes('ALTER TABLE')) { migraciones.push(sql); return [{ affectedRows: 0 }] }
  if (sql.includes('CREATE TABLE') || sql.includes('INSERT IGNORE')) return [{ affectedRows: 0 }]
  throw new Error(`Consulta no prevista: ${sql}`)
}

pool.getConnection = async () => ({
  async beginTransaction() {},
  async commit() {},
  async rollback() {},
  release() {},
  async execute(sql, params = []) {
    if (sql.includes('SELECT id FROM dt_estado_apronte')) return [[{ id: 1 }]]
    if (sql.includes('INSERT INTO aprontes')) {
      registro = {
        id: 1, cliente_id: params[0], vehiculo_id: params[1], mecanico_id: params[2],
        nombre: params[3], fecha: params[4], hora: params[5], telefono: params[6],
        localidad: params[7], observaciones: params[8], marca: params[9], modelo: params[10],
        numero_motor: params[11], factura: params[12], constancia_entrega: params[13], estado: params[14],
        repuestos_garantia: params[15]
      }
      return [{ insertId: 1 }]
    }
    if (sql.includes('SELECT * FROM aprontes')) return [[registro]]
    if (sql.includes('UPDATE aprontes')) {
      Object.assign(registro, {
        nombre: params[0], fecha: params[1], hora: params[2], telefono: params[3],
        localidad: params[4], observaciones: params[5], marca: params[6], modelo: params[7],
        numero_motor: params[8], factura: params[9], constancia_entrega: params[10], estado: params[12],
        repuestos_garantia: params[13]
      })
      return [{ affectedRows: 1 }]
    }
    throw new Error(`Consulta no prevista: ${sql}`)
  }
})

test('crea y actualiza constancia sin cliente ficticio ni horario', async () => {
  const constancia = {
    respuestas: { manual: 'si', herramientas: 'no' },
    persona_retira: 'Ana', celular_retira: '099123456', fecha_retiro: '2026-01-03'
  }
  await crearApronte({ fecha: '2026-01-01', nombre: 'Ana', telefono: '099123456', constancia_entrega: constancia })
  assert.equal(registro.cliente_id, null)
  assert.equal(registro.vehiculo_id, null)
  assert.equal(registro.hora, null)
  for (const campo of ['localidad', 'observaciones', 'marca', 'modelo', 'numero_motor', 'factura', 'repuestos_garantia']) {
    assert.equal(registro[campo], '-', campo)
  }
  assert.equal(JSON.parse(registro.constancia_entrega).respuestas.manual, 'si')
  assert.equal(JSON.parse(registro.constancia_entrega).respuestas.luces, null)
  assert.ok(migraciones.some((sql) => sql.includes('constancia_entrega')))
  assert.ok(migraciones.some((sql) => sql.includes('cliente_id int NULL')))
  assert.ok(migraciones.some((sql) => sql.includes('hora varchar(10) NULL')))

  constancia.respuestas.manual = 'no'
  await actualizarApronte(1, { constancia_entrega: constancia, observaciones: 'Revisado' })
  assert.equal(registro.observaciones, 'Revisado')
  assert.equal(registro.localidad, '-')
  assert.equal(registro.repuestos_garantia, '-')
  assert.equal(JSON.parse(registro.constancia_entrega).respuestas.manual, 'no')
  await actualizarApronte(1, { estado: 'ENTREGADA', actor: { role: 'taller' } })
  assert.equal(registro.estado, 'ENTREGADA')
  assert.equal(JSON.parse(registro.constancia_entrega).persona_retira, 'Ana')
  await assert.rejects(crearApronte({ fecha: '2026-01-01', nombre: 'Ana', telefono: '099', constancia_entrega: { respuestas: { manual: 'otro' } } }), /Respuesta invalida/)
  await assert.rejects(crearApronte({ fecha: '2026-01-01', nombre: ' ', telefono: '099', constancia_entrega: constancia }), /Campo requerido: nombre/)
  await assert.rejects(crearApronte({ fecha: '2026-01-01', nombre: 'Ana', telefono: '', constancia_entrega: constancia }), /Campo requerido: telefono/)
  await assert.rejects(actualizarApronte(1, { telefono: ' ' }), /Campo requerido: telefono/)
  await assert.rejects(crearApronte({ fecha: '2026-01-01' }), /desactivada temporalmente/)
})
