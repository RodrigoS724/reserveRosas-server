import test from 'node:test'
import assert from 'node:assert/strict'
import { getPool } from '../db.js'
import { crearReserva, ReservaWebError } from '../reservas.js'

process.env.MYSQL_HOST = 'test'
process.env.MYSQL_USER = 'test'
process.env.MYSQL_DATABASE = 'test'

const pool = getPool()
const reservas = []
const clientes = new Map()
const locks = new Map()
let nextCliente = 1

pool.execute = async (sql, params) => {
  assert.match(sql, /INFORMATION_SCHEMA\.COLUMNS/)
  return [[{ total: params[1] === 'detalle' ? 0 : 1 }]]
}

pool.getConnection = async () => {
  let pending = null
  let locked
  return {
    async beginTransaction() {},
    async commit() {
      if (pending) reservas.push(pending)
      pending = null
    },
    async rollback() { pending = null },
    release() {},
    destroy() {},
    async execute(sql, params = []) {
      if (sql.includes('GET_LOCK')) {
        while (locks.has(params[0])) await locks.get(params[0]).promise
        let release
        const promise = new Promise((resolve) => { release = resolve })
        locked = params[0]
        locks.set(locked, { promise, release })
        return [[{ acquired: 1 }]]
      }
      if (sql.includes('RELEASE_LOCK')) {
        const lock = locks.get(locked)
        locks.delete(locked)
        lock.release()
        return [[{ released: 1 }]]
      }
      if (sql.includes('INSERT INTO clientes')) {
        const cedula = params[0]
        if (!cedula || !clientes.has(cedula)) clientes.set(cedula, nextCliente++)
        return [{ insertId: clientes.get(cedula) }]
      }
      if (sql.includes('SELECT id FROM reservas')) {
        const [fecha, clienteId, cedula] = params
        const found = reservas.find((r) => r.fecha === fecha &&
          (r.cliente_id === clienteId || String(r.cedula).replace(/\D/g, '').replace(/^0+/, '') === cedula))
        return [found ? [{ id: found.id }] : []]
      }
      if (sql.includes('SELECT id FROM dt_')) return [[{ id: 1 }]]
      if (sql.includes('INSERT INTO reservas')) {
        const columns = sql.match(/INSERT INTO reservas \(([^)]+)\)/)[1].split(', ')
        pending = Object.fromEntries(columns.map((column, i) => [column, params[i]]))
        pending.id = reservas.length + 1
        return [{ insertId: pending.id }]
      }
      if (sql.includes('INSERT INTO vehiculo_eventos')) {
        assert.equal(params[9], pending.detalles || null)
        return [{ insertId: 1 }]
      }
      throw new Error(`Consulta no prevista: ${sql}`)
    }
  }
}

const base = {
  nombre: 'Cliente',
  cedula: '1.234.567-8',
  telefono: '099123456',
  fecha: '2030-01-03',
  hora: '10:00',
  tipo_turno: 'Particular',
  particular_tipo: 'Service',
  km: '1000',
  detalles: 'Revisar el freno',
  marca: '',
  modelo: '',
  matricula: ''
}

test('la web guarda la descripcion y rechaza la misma cedula el mismo dia', async () => {
  await crearReserva(base, { desdeWeb: true })
  assert.equal(reservas[0].detalles, base.detalles)
  reservas[0].estado = 'cancelado'
  await assert.rejects(
    crearReserva({ ...base, cedula: '12345678', hora: '11:00' }, { desdeWeb: true }),
    (error) => error instanceof ReservaWebError && error.statusCode === 409
  )
  await crearReserva({ ...base, fecha: '2030-01-04' }, { desdeWeb: true })
})

test('descripcion obligatoria en service y reparacion, pero no en toma ni escritorio', async () => {
  await assert.rejects(
    crearReserva({ ...base, detalles: '   ' }, { desdeWeb: true }),
    (error) => error instanceof ReservaWebError && error.statusCode === 400
  )
  await assert.rejects(
    crearReserva({ ...base, particular_tipo: 'Taller', detalles: '' }, { desdeWeb: true }),
    (error) => error instanceof ReservaWebError && error.statusCode === 400
  )
  await crearReserva({ ...base, tipo_turno: 'Toma', cedula: '', detalles: '' }, { desdeWeb: true })
  await crearReserva({ ...base, detalles: '' })
})

test('la descripcion de reparacion en garantia se guarda en ambos campos', async () => {
  const data = {
    ...base,
    fecha: '2030-01-05',
    tipo_turno: 'Garantia',
    garantia_tipo: 'Reparacion',
    garantia_problema: base.detalles
  }
  await crearReserva(data, { desdeWeb: true })
  const saved = reservas.find((reserva) => reserva.fecha === data.fecha)
  assert.equal(saved.detalles, base.detalles)
  assert.equal(saved.garantia_problema, base.detalles)
})

test('dos solicitudes web simultaneas equivalentes no generan dos reservas', async () => {
  const data = { ...base, fecha: '2030-02-01', cedula: '01234567' }
  const results = await Promise.allSettled([
    crearReserva(data, { desdeWeb: true }),
    crearReserva({ ...data, cedula: '1.234.567' }, { desdeWeb: true })
  ])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  const rejected = results.find((result) => result.status === 'rejected')
  assert.equal(rejected.reason.statusCode, 409)
})
