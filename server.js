const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
require('dotenv').config();

const pool = require('./db');
const { verificarToken, soloAdmin } = require('./middleware/auth');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

function leerCookieToken(req) {
    const cookieHeader = req.headers.cookie || '';
    const partes = cookieHeader.split(';');
    for (let i = 0; i < partes.length; i++) {
        const item = partes[i].trim();
        if (item.startsWith('medcore_token=')) {
            return decodeURIComponent(item.substring('medcore_token='.length));
        }
    }
    return null;
}

function exigirSesionPagina(req, res, next) {
    const token = leerCookieToken(req);
    if (!token) {
        return res.redirect('/login.html');
    }
    try {
        jwt.verify(token, process.env.JWT_SECRET);
        next();
    } catch (err) {
        res.clearCookie('medcore_token');
        return res.redirect('/login.html');
    }
}

// Proteger raíz e index.html antes de servir archivos estáticos
app.get('/', (req, res) => {
    const token = leerCookieToken(req);
    if (!token) return res.redirect('/login.html');
    try {
        jwt.verify(token, process.env.JWT_SECRET);
        return res.sendFile(path.join(__dirname, 'public', 'index.html'));
    } catch (err) {
        res.clearCookie('medcore_token');
        return res.redirect('/login.html');
    }
});

app.get('/index.html', exigirSesionPagina, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Evitar que express.static sirva index.html sin pasar por exigirSesionPagina
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

// Configuración de Multer para subir PDF y Excel al servidor
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, path.join(__dirname, 'uploads')),
    filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname.replace(/\s+/g, '_'))
});

const fileFilter = (req, file, cb) => {
    const allowed = [
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-excel'
    ];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Solo se permiten archivos PDF y Excel (.xlsx, .xls)'), false);
};

const upload = multer({ storage, fileFilter, limits: { fileSize: 10 * 1024 * 1024 } });

// Crear usuarios iniciales automáticamente si no existen
async function inicializarUsuarios() {
    try {
        const [rows] = await pool.query('SELECT COUNT(*) AS total FROM usuarios');
        if (rows[0].total === 0) {
            const passAdmin = await bcrypt.hash('admin123', 10);
            const passUser = await bcrypt.hash('user123', 10);
            await pool.query(
                'INSERT INTO usuarios (nombre, email, password, rol) VALUES (?, ?, ?, ?), (?, ?, ?, ?)',
                ['Admin Biomédico', 'admin@medcore.com', passAdmin, 'admin', 'Técnico General', 'usuario@medcore.com', passUser, 'usuario']
            );
            console.log('Usuarios iniciales creados: admin@medcore.com (admin123) y usuario@medcore.com (user123)');
        }
    } catch (err) {
        console.error('Error al inicializar usuarios:', err.message);
    }
}
inicializarUsuarios();

// ==================== AUTENTICACIÓN ====================
app.post('/api/auth/login', async (req, res) => {
    const { email, password } = req.body;
    try {
        const [rows] = await pool.query('SELECT * FROM usuarios WHERE email = ?', [email]);
        if (rows.length === 0) return res.status(401).json({ error: 'Credenciales incorrectas' });

        const usuario = rows[0];
        const valida = await bcrypt.compare(password, usuario.password);
        if (!valida) return res.status(401).json({ error: 'Credenciales incorrectas' });

        const token = jwt.sign(
            { id: usuario.id, nombre: usuario.nombre, rol: usuario.rol },
            process.env.JWT_SECRET,
            { expiresIn: '8h' }
        );

        res.cookie('medcore_token', token, {
            httpOnly: true,
            sameSite: 'lax',
            maxAge: 8 * 60 * 60 * 1000
        });

        res.json({ token, usuario: { id: usuario.id, nombre: usuario.nombre, email: usuario.email, rol: usuario.rol } });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/auth/logout', (req, res) => {
    res.clearCookie('medcore_token');
    res.json({ ok: true });
});

// ==================== 01. PANEL PRINCIPAL Y CONSULTAS AVANZADAS ====================
app.get('/api/dashboard', verificarToken, async (req, res) => {
    try {
        const [[pacientes]] = await pool.query('SELECT COUNT(*) AS total FROM pacientes');
        const [[equipos]] = await pool.query('SELECT COUNT(*) AS total, SUM(costo_adquisicion) AS valor_total, AVG(costo_adquisicion) AS costo_promedio FROM equipos_medicos');
        const [[mantenimientos]] = await pool.query('SELECT COUNT(*) AS total, IFNULL(SUM(costo), 0) AS gasto_total FROM mantenimientos');
        const [[personal]] = await pool.query('SELECT COUNT(*) AS total FROM personal');

        const [vistaEquipos] = await pool.query('SELECT * FROM vista_equipos_detalle');

        const [equiposAltoValor] = await pool.query(`
            SELECT nombre, marca, modelo, costo_adquisicion, estado
            FROM equipos_medicos
            WHERE costo_adquisicion > (SELECT AVG(costo_adquisicion) FROM equipos_medicos)
        `);

        const [estadosEquipos] = await pool.query('SELECT estado, COUNT(*) AS cantidad FROM equipos_medicos GROUP BY estado');

        res.json({
            kpis: {
                pacientes: pacientes.total,
                equipos: equipos.total,
                valor_equipos: equipos.valor_total || 0,
                costo_promedio: equipos.costo_promedio || 0,
                mantenimientos: mantenimientos.total,
                gasto_mantenimiento: mantenimientos.gasto_total,
                personal: personal.total
            },
            vistaEquipos,
            equiposAltoValor,
            estadosEquipos
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== 02. GESTIÓN DE PACIENTES ====================
app.get('/api/pacientes', verificarToken, async (req, res) => {
    const q = req.query.q || '';
    try {
        const [rows] = await pool.query(
            'SELECT * FROM pacientes WHERE nombre LIKE ? OR curp LIKE ? ORDER BY id DESC',
            [`%${q}%`, `%${q}%`]
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/pacientes', verificarToken, async (req, res) => {
    const { nombre, curp, fecha_nacimiento, telefono, tipo_sangre } = req.body;
    try {
        const [result] = await pool.query(
            'INSERT INTO pacientes (nombre, curp, fecha_nacimiento, telefono, tipo_sangre) VALUES (?, ?, ?, ?, ?)',
            [nombre, curp, fecha_nacimiento || null, telefono, tipo_sangre]
        );
        res.status(201).json({ id: result.insertId, mensaje: 'Paciente registrado correctamente' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/pacientes/:id', verificarToken, async (req, res) => {
    const { nombre, telefono, tipo_sangre } = req.body;
    try {
        await pool.query('UPDATE pacientes SET nombre=?, telefono=?, tipo_sangre=? WHERE id=?', [nombre, telefono, tipo_sangre, req.params.id]);
        res.json({ mensaje: 'Paciente actualizado correctamente' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/pacientes/:id', verificarToken, soloAdmin, async (req, res) => {
    try {
        await pool.query('DELETE FROM pacientes WHERE id = ?', [req.params.id]);
        res.json({ mensaje: 'Paciente eliminado correctamente' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/signos', verificarToken, async (req, res) => {
    const { paciente_id, temperatura, presion_arterial, frecuencia_cardiaca, oxigenacion } = req.body;
    try {
        await pool.query(
            'INSERT INTO signos_vitales (paciente_id, temperatura, presion_arterial, frecuencia_cardiaca, oxigenacion) VALUES (?, ?, ?, ?, ?)',
            [paciente_id, temperatura, presion_arterial, frecuencia_cardiaca, oxigenacion]
        );
        res.status(201).json({ mensaje: 'Signos vitales registrados' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== 03. EQUIPOS MÉDICOS ====================
app.get('/api/equipos', verificarToken, async (req, res) => {
    const q = req.query.q || '';
    try {
        const [rows] = await pool.query(
            'SELECT * FROM vista_equipos_detalle WHERE equipo LIKE ? OR marca LIKE ? OR numero_serie LIKE ? ORDER BY id DESC',
            [`%${q}%`, `%${q}%`, `%${q}%`]
        );
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/equipos', verificarToken, async (req, res) => {
    const { nombre, marca, modelo, numero_serie, estado, costo_adquisicion, departamento_id } = req.body;
    try {
        await pool.query(
            'INSERT INTO equipos_medicos (nombre, marca, modelo, numero_serie, estado, costo_adquisicion, departamento_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [nombre, marca, modelo, numero_serie, estado || 'Operativo', costo_adquisicion || 0, departamento_id || 1]
        );
        res.status(201).json({ mensaje: 'Equipo médico registrado' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/equipos/:id', verificarToken, soloAdmin, async (req, res) => {
    try {
        await pool.query('DELETE FROM equipos_medicos WHERE id = ?', [req.params.id]);
        res.json({ mensaje: 'Equipo eliminado' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== 04. MANTENIMIENTO BIOMÉDICO ====================
app.get('/api/mantenimientos', verificarToken, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT m.*, e.nombre AS equipo_nombre
            FROM mantenimientos m
            JOIN equipos_medicos e ON m.equipo_id = e.id
            ORDER BY m.fecha_servicio DESC
        `);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/mantenimientos', verificarToken, async (req, res) => {
    const { equipo_id, tipo, descripcion, costo, tecnico_responsable, nuevo_estado } = req.body;
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        await connection.query(
            'INSERT INTO mantenimientos (equipo_id, tipo, descripcion, costo, tecnico_responsable) VALUES (?, ?, ?, ?, ?)',
            [equipo_id, tipo, descripcion, costo || 0, tecnico_responsable]
        );

        await connection.query(
            'UPDATE equipos_medicos SET estado = ? WHERE id = ?',
            [nuevo_estado || 'En Mantenimiento', equipo_id]
        );

        await connection.commit();
        res.status(201).json({ mensaje: 'Mantenimiento registrado y estado del equipo actualizado (Transacción exitosa)' });
    } catch (err) {
        await connection.rollback();
        res.status(500).json({ error: 'Transacción revertida: ' + err.message });
    } finally {
        connection.release();
    }
});

// ==================== 05. PERSONAL HOSPITALARIO ====================
app.get('/api/personal', verificarToken, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT p.*, d.nombre AS departamento
            FROM personal p
            LEFT JOIN departamentos d ON p.departamento_id = d.id
            ORDER BY p.id DESC
        `);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/personal', verificarToken, soloAdmin, async (req, res) => {
    const { nombre, especialidad, cedula, departamento_id, fecha_ingreso } = req.body;
    try {
        await pool.query(
            'INSERT INTO personal (nombre, especialidad, cedula, departamento_id, fecha_ingreso) VALUES (?, ?, ?, ?, ?)',
            [nombre, especialidad, cedula, departamento_id || 1, fecha_ingreso || null]
        );
        res.status(201).json({ mensaje: 'Personal registrado correctamente' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/personal/:id', verificarToken, soloAdmin, async (req, res) => {
    try {
        await pool.query('DELETE FROM personal WHERE id = ?', [req.params.id]);
        res.json({ mensaje: 'Personal eliminado' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== 06. LABORATORIO CLÍNICO ====================
app.get('/api/laboratorio', verificarToken, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT m.id, m.codigo_barra, m.tipo_muestra, m.fecha_toma, p.nombre AS paciente,
                   e.nombre_estudio, e.estado, r.valor_resultado
            FROM muestras m
            JOIN pacientes p ON m.paciente_id = p.id
            LEFT JOIN estudios e ON e.muestra_id = m.id
            LEFT JOIN resultados r ON r.estudio_id = e.id
            ORDER BY m.id DESC
        `);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/laboratorio', verificarToken, async (req, res) => {
    const { paciente_id, tipo_muestra, codigo_barra, nombre_estudio, valor_resultado } = req.body;
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [mRes] = await conn.query(
            'INSERT INTO muestras (paciente_id, tipo_muestra, codigo_barra) VALUES (?, ?, ?)',
            [paciente_id, tipo_muestra, codigo_barra]
        );
        const [eRes] = await conn.query(
            'INSERT INTO estudios (muestra_id, nombre_estudio, estado) VALUES (?, ?, ?)',
            [mRes.insertId, nombre_estudio, valor_resultado ? 'Completado' : 'Pendiente']
        );
        if (valor_resultado) {
            await conn.query('INSERT INTO resultados (estudio_id, valor_resultado) VALUES (?, ?)', [eRes.insertId, valor_resultado]);
        }
        await conn.commit();
        res.status(201).json({ mensaje: 'Estudio de laboratorio registrado' });
    } catch (err) {
        await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

// ==================== 07. MEDICAMENTOS E INSUMOS ====================
app.get('/api/medicamentos', verificarToken, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT m.*, i.existencia, i.stock_minimo
            FROM medicamentos m
            LEFT JOIN inventario i ON m.id = i.medicamento_id
            ORDER BY m.fecha_caducidad ASC
        `);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/medicamentos', verificarToken, async (req, res) => {
    const { nombre, presentacion, lote, fecha_caducidad, existencia, stock_minimo } = req.body;
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        const [med] = await conn.query(
            'INSERT INTO medicamentos (nombre, presentacion, lote, fecha_caducidad) VALUES (?, ?, ?, ?)',
            [nombre, presentacion, lote, fecha_caducidad || null]
        );
        await conn.query(
            'INSERT INTO inventario (medicamento_id, existencia, stock_minimo) VALUES (?, ?, ?)',
            [med.insertId, existencia || 0, stock_minimo || 10]
        );
        await conn.commit();
        res.status(201).json({ mensaje: 'Medicamento e inventario registrados' });
    } catch (err) {
        await conn.rollback();
        res.status(500).json({ error: err.message });
    } finally {
        conn.release();
    }
});

// ==================== 08. REPORTES Y ARCHIVOS ====================
app.get('/api/reportes', verificarToken, async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT r.id, r.titulo, r.archivo_nombre, r.archivo_tipo, r.fecha_subida, u.nombre AS autor
            FROM reportes r
            LEFT JOIN usuarios u ON r.subido_por = u.id
            ORDER BY r.fecha_subida DESC
        `);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/reportes/subir', verificarToken, upload.single('archivo'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Debe seleccionar un archivo PDF o Excel.' });
    try {
        const fileBuffer = fs.readFileSync(req.file.path);
        await pool.query(
            'INSERT INTO reportes (titulo, archivo_nombre, archivo_tipo, archivo_ruta, archivo_datos, subido_por) VALUES (?, ?, ?, ?, ?, ?)',
            [req.body.titulo || req.file.originalname, req.file.originalname, req.file.mimetype, req.file.path, fileBuffer, req.usuario.id]
        );
        res.status(201).json({ mensaje: 'Archivo guardado en el servidor y en la base de datos correctamente.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/reportes/descargar-servidor/:id', verificarToken, async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT archivo_nombre, archivo_ruta FROM reportes WHERE id = ?', [req.params.id]);
        if (rows.length === 0) return res.status(404).json({ error: 'Archivo no encontrado' });
        res.download(rows[0].archivo_ruta, rows[0].archivo_nombre);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/reportes/descargar-bd/:id', verificarToken, async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT archivo_nombre, archivo_tipo, archivo_datos FROM reportes WHERE id = ?', [req.params.id]);
        if (rows.length === 0) return res.status(404).json({ error: 'Archivo no encontrado' });
        res.setHeader('Content-Type', rows[0].archivo_tipo);
        res.setHeader('Content-Disposition', `attachment; filename="${rows[0].archivo_nombre}"`);
        res.send(rows[0].archivo_datos);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Servidor MedCore corriendo en http://localhost:${PORT}/login.html`);
});