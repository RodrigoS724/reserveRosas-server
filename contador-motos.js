import { execute } from './db.js'

let schemaReady = false

async function ensureSchema() {
  if (schemaReady) return
  await execute(`CREATE TABLE IF NOT EXISTS contador_motos (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    nombre VARCHAR(255) NOT NULL,
    moto VARCHAR(255) NOT NULL,
    fecha DATE NOT NULL
  )`)
  const rows = await execute(
    `SELECT COUNT(*) AS total FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuarios' AND COLUMN_NAME = 'acceso_contador_motos'`
  )
  if (!Number(rows[0]?.total)) {
    try {
      await execute('ALTER TABLE usuarios ADD COLUMN acceso_contador_motos TINYINT NOT NULL DEFAULT 0')
    } catch (error) {
      if (error.code !== 'ER_DUP_FIELDNAME') throw error
    }
  }
  schemaReady = true
}

export async function tieneAcceso(data = {}) {
  await ensureSchema()
  const username = String(data?.actor?.username || '').trim()
  if (!username) return false
  const rows = await execute(
    'SELECT acceso_contador_motos FROM usuarios WHERE username = ? AND activo = 1 LIMIT 1',
    [username]
  )
  return Number(rows[0]?.acceso_contador_motos) === 1
}

async function exigirAcceso(data) {
  if (!(await tieneAcceso(data))) throw new Error('No tienes acceso al contador de motos')
}

export async function listar(data) {
  await exigirAcceso(data)
  return execute("SELECT id, nombre, moto, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha FROM contador_motos ORDER BY fecha DESC, id DESC")
}

export async function guardar(data = {}) {
  await exigirAcceso(data)
  const nombre = String(data.nombre || '').trim()
  const moto = String(data.moto || '').trim()
  if (!nombre || !moto) throw new Error('Ingresá el nombre y la moto')
  if (nombre.length > 255 || moto.length > 255) throw new Error('El nombre o la moto supera los 255 caracteres')
  if (data.id != null) {
    const id = Number(data.id)
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('ID invalido')
    const result = await execute('UPDATE contador_motos SET nombre = ?, moto = ? WHERE id = ?', [nombre, moto, id])
    if (!result.affectedRows) throw new Error('Registro no encontrado')
    return { id }
  }
  const result = await execute('INSERT INTO contador_motos (nombre, moto, fecha) VALUES (?, ?, CURDATE())', [nombre, moto])
  return { id: Number(result.insertId) }
}

export async function borrar(data = {}) {
  await exigirAcceso(data)
  const id = Number(data.id)
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('ID invalido')
  const result = await execute('DELETE FROM contador_motos WHERE id = ?', [id])
  if (!result.affectedRows) throw new Error('Registro no encontrado')
  return { ok: true }
}
