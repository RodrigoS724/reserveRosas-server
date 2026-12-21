import test from 'node:test'
import assert from 'node:assert/strict'
import { getPool } from '../db.js'
import { handleIpc } from '../ipc-handlers.js'

process.env.MYSQL_HOST = 'test'
process.env.MYSQL_USER = 'test'
process.env.MYSQL_DATABASE = 'test'
const pool = getPool()
const usuarios = new Map([
  ['autorizado', { acceso: 1, activo: true }],
  ['sin_acceso', { acceso: 0, activo: true }],
  ['inactivo', { acceso: 1, activo: false }]
])
const registros = new Map()
let columnExists = false
let fechaActual = '2026-12-20'
let nextId = 1

pool.execute = async (sql, params = []) => {
  assert.equal((sql.match(/\?/g) || []).length, params.length)
  if (sql.includes('CREATE TABLE IF NOT EXISTS contador_motos')) return [{ affectedRows: 0 }]
  if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return [[{ total: columnExists ? 1 : 0 }]]
  if (sql.startsWith('ALTER TABLE usuarios')) {
    columnExists = true
    return [{ affectedRows: 0 }]
  }
  if (sql.includes('SELECT acceso_contador_motos')) {
    const user = usuarios.get(params[0])
    return [user?.activo ? [{ acceso_contador_motos: user.acceso }] : []]
  }
  if (sql.startsWith('SELECT id, nombre, moto')) return [[...registros.values()].map((row) => ({ ...row }))]
  if (sql.startsWith('INSERT INTO contador_motos')) {
    assert.match(sql, /CURDATE\(\)/)
    const id = nextId++
    registros.set(id, { id, nombre: params[0], moto: params[1], fecha: fechaActual })
    return [{ insertId: id }]
  }
  if (sql.startsWith('UPDATE contador_motos')) {
    const row = registros.get(params[2])
    if (!row) return [{ affectedRows: 0 }]
    row.nombre = params[0]
    row.moto = params[1]
    return [{ affectedRows: 1 }]
  }
  if (sql.startsWith('DELETE FROM contador_motos')) {
    return [{ affectedRows: registros.delete(params[0]) ? 1 : 0 }]
  }
  throw new Error(`Consulta no prevista: ${sql}`)
}

const actor = { username: 'autorizado' }
const call = (channel, data) => handleIpc(`contador-motos:${channel}`, [data])

test('migra la columna y verifica usuarios activos y habilitados', async () => {
  assert.equal(await call('acceso', { actor }), true)
  assert.equal(columnExists, true)
  for (const username of ['', 'sin_acceso', 'inactivo', 'inexistente']) {
    assert.equal(await call('acceso', { actor: { username } }), false)
    for (const channel of ['list', 'save', 'delete']) {
      await assert.rejects(call(channel, { actor: { username }, id: 1, nombre: 'Ana', moto: 'Moto' }), /acceso/i)
    }
  }
})

test('valida campos y administra registros conservando la fecha original', async () => {
  await assert.rejects(call('save', { actor, nombre: '  ', moto: 'Moto' }), /nombre/i)
  await assert.rejects(call('save', { actor, nombre: 'Ana', moto: '' }), /moto/i)
  await assert.rejects(call('save', { actor, id: -1, nombre: 'Ana', moto: 'Moto' }), /ID/i)
  const { id } = await call('save', { actor, nombre: ' Ana ', moto: ' Moto ', fecha: '2000-01-01' })
  assert.deepEqual(await call('list', { actor }), [{ id, nombre: 'Ana', moto: 'Moto', fecha: '2026-12-20' }])
  fechaActual = '2026-12-21'
  await call('save', { actor, id, nombre: 'Beto', moto: 'Otra' })
  assert.equal((await call('list', { actor }))[0].fecha, '2026-12-20')
  await assert.rejects(call('save', { actor, id: 999, nombre: 'Ana', moto: 'Moto' }), /no encontrado/i)
  assert.deepEqual(await call('delete', { actor, id }), { ok: true })
  assert.deepEqual(await call('list', { actor }), [])
  await assert.rejects(call('delete', { actor, id }), /no encontrado/i)
})

test('un permiso retirado se aplica a la siguiente operación', async () => {
  usuarios.get('autorizado').acceso = 0
  await assert.rejects(call('list', { actor }), /acceso/i)
})
