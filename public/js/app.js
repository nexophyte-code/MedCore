const token = localStorage.getItem('medcore_token');
let usuario = null;

try {
    usuario = JSON.parse(localStorage.getItem('medcore_user') || 'null');
} catch (e) {
    usuario = null;
}

if (!token || !usuario) {
    window.location.href = '/login.html';
}

const userInfoEl = document.getElementById('userInfo');
if (userInfoEl && usuario) {
    userInfoEl.innerHTML = '<strong>' + (usuario.nombre || 'Usuario') + '</strong><br>Rol: ' + String(usuario.rol || 'usuario').toUpperCase();
}

function headersAuth(isJson = true) {
    const h = { 'Authorization': 'Bearer ' + token };
    if (isJson) h['Content-Type'] = 'application/json';
    return h;
}

function irConfirmacion(tipo, titulo, mensaje) {
    window.location.href = '/confirmacion.html?tipo=' + tipo + '&titulo=' + encodeURIComponent(titulo) + '&mensaje=' + encodeURIComponent(mensaje);
}

function cerrarSesion() {
    localStorage.clear();
    fetch('/api/auth/logout', { method: 'POST' })
        .finally(function() {
            window.location.href = '/login.html';
        });
}

window.mostrarModulo = function(id, btn) {
    document.querySelectorAll('.module-section').forEach((sec) => {
        sec.classList.remove('active');
    });
    document.querySelectorAll('.nav-btn').forEach((b) => {
        b.classList.remove('active');
    });

    const destino = document.getElementById(id);
    if (destino) {
        destino.classList.add('active');
    }
    if (btn) {
        btn.classList.add('active');
    }
};

// ==================== 01. DASHBOARD ====================
let chartInstance = null;
async function cargarDashboard() {
    try {
        const res = await fetch('/api/dashboard', { headers: headersAuth() });
        if (res.status === 401 || res.status === 403) return cerrarSesion();
        const data = await res.json();
        if (!res.ok || !data.kpis) return;

        document.getElementById('kpiGrid').innerHTML = `
            <div class="kpi-card"><small>Pacientes Registrados</small><h3>${data.kpis.pacientes}</h3></div>
            <div class="kpi-card"><small>Equipos Médicos</small><h3>${data.kpis.equipos}</h3></div>
            <div class="kpi-card"><small>Valor Total Equipos</small><h3>$${Number(data.kpis.valor_equipos).toLocaleString()}</h3></div>
            <div class="kpi-card"><small>Gasto Mantenimientos</small><h3>$${Number(data.kpis.gasto_mantenimiento).toLocaleString()}</h3></div>
        `;

        document.getElementById('tablaAltoValor').innerHTML = (data.equiposAltoValor || []).map((e) => `
            <tr><td>${e.nombre}</td><td>${e.marca}</td><td>${e.modelo}</td><td>$${Number(e.costo_adquisicion).toLocaleString()}</td><td>${e.estado}</td></tr>
        `).join('');

        const canvas = document.getElementById('equiposChart');
        if (canvas && typeof Chart !== 'undefined') {
            const ctx = canvas.getContext('2d');
            if (chartInstance) chartInstance.destroy();
            chartInstance = new Chart(ctx, {
                type: 'doughnut',
                data: {
                    labels: (data.estadosEquipos || []).map((x) => x.estado),
                    datasets: [{
                        data: (data.estadosEquipos || []).map((x) => x.cantidad),
                        backgroundColor: ['#00a896', '#d97706', '#dc2626']
                    }]
                }
            });
        }
    } catch (err) {
        console.error('Error al cargar dashboard:', err);
    }
}

// ==================== 02. PACIENTES (Búsqueda keyup) ====================
async function cargarPacientes(q = '') {
    try {
        const res = await fetch('/api/pacientes?q=' + encodeURIComponent(q), { headers: headersAuth() });
        const rows = await res.json();
        if (!Array.isArray(rows)) return;
        document.getElementById('tablaPacientes').innerHTML = rows.map((p) => `
            <tr>
                <td>${p.id}</td><td>${p.nombre}</td><td>${p.curp || '-'}</td><td>${p.telefono || '-'}</td><td>${p.tipo_sangre || '-'}</td>
                <td>${usuario && usuario.rol === 'admin' ? `<button class="btn btn-danger" onclick="eliminarRegistro('/api/pacientes/${p.id}')">Eliminar</button>` : '<small>Solo lectura</small>'}</td>
            </tr>
        `).join('');
    } catch (err) {
        console.error('Error al cargar pacientes:', err);
    }
}

document.getElementById('buscarPaciente').addEventListener('keyup', (e) => {
    cargarPacientes(e.target.value);
});

document.getElementById('formPaciente').addEventListener('submit', async (e) => {
    e.preventDefault();
    await enviarFormulario('/api/pacientes', e.target, 'Paciente Registrado');
});

// ==================== 03. EQUIPOS (Búsqueda keyup) ====================
async function cargarEquipos(q = '') {
    try {
        const res = await fetch('/api/equipos?q=' + encodeURIComponent(q), { headers: headersAuth() });
        const rows = await res.json();
        if (!Array.isArray(rows)) return;
        document.getElementById('tablaEquipos').innerHTML = rows.map((eq) => {
            const badge = eq.estado === 'Operativo' ? 'badge-ok' : (eq.estado === 'En Mantenimiento' ? 'badge-warn' : 'badge-err');
            return `
            <tr>
                <td>${eq.id}</td><td>${eq.equipo}</td><td>${eq.marca} ${eq.modelo || ''}</td><td>${eq.numero_serie || '-'}</td><td>${eq.departamento}</td>
                <td><span class="badge ${badge}">${eq.estado}</span></td>
                <td>${usuario && usuario.rol === 'admin' ? `<button class="btn btn-danger" onclick="eliminarRegistro('/api/equipos/${eq.id}')">Eliminar</button>` : '<small>-</small>'}</td>
            </tr>`;
        }).join('');
    } catch (err) {
        console.error('Error al cargar equipos:', err);
    }
}

document.getElementById('buscarEquipo').addEventListener('keyup', (e) => {
    cargarEquipos(e.target.value);
});

document.getElementById('formEquipo').addEventListener('submit', async (e) => {
    e.preventDefault();
    await enviarFormulario('/api/equipos', e.target, 'Equipo Registrado');
});

// ==================== 04. MANTENIMIENTO ====================
async function cargarMantenimientos() {
    try {
        const res = await fetch('/api/mantenimientos', { headers: headersAuth() });
        const rows = await res.json();
        if (!Array.isArray(rows)) return;
        document.getElementById('tablaMantenimientos').innerHTML = rows.map((m) => `
            <tr><td>${m.id}</td><td>${m.equipo_nombre}</td><td>${m.tipo}</td><td>${m.descripcion}</td><td>$${m.costo}</td><td>${m.tecnico_responsable}</td><td>${new Date(m.fecha_servicio).toLocaleString()}</td></tr>
        `).join('');
    } catch (err) {
        console.error('Error al cargar mantenimientos:', err);
    }
}

document.getElementById('formMantenimiento').addEventListener('submit', async (e) => {
    e.preventDefault();
    await enviarFormulario('/api/mantenimientos', e.target, 'Transacción Completada');
});

// ==================== 05. PERSONAL ====================
async function cargarPersonal() {
    try {
        const res = await fetch('/api/personal', { headers: headersAuth() });
        const rows = await res.json();
        if (!Array.isArray(rows)) return;
        document.getElementById('tablaPersonal').innerHTML = rows.map((p) => `
            <tr>
                <td>${p.id}</td><td>${p.nombre}</td><td>${p.especialidad}</td><td>${p.cedula || '-'}</td><td>${p.departamento || '-'}</td>
                <td>${usuario && usuario.rol === 'admin' ? `<button class="btn btn-danger" onclick="eliminarRegistro('/api/personal/${p.id}')">Eliminar</button>` : '-'}</td>
            </tr>
        `).join('');
    } catch (err) {
        console.error('Error al cargar personal:', err);
    }
}

document.getElementById('formPersonal').addEventListener('submit', async (e) => {
    e.preventDefault();
    await enviarFormulario('/api/personal', e.target, 'Personal Registrado');
});

// ==================== 06. LABORATORIO ====================
async function cargarLaboratorio() {
    try {
        const res = await fetch('/api/laboratorio', { headers: headersAuth() });
        const rows = await res.json();
        if (!Array.isArray(rows)) return;
        document.getElementById('tablaLaboratorio').innerHTML = rows.map((l) => `
            <tr><td>${l.codigo_barra}</td><td>${l.paciente}</td><td>${l.tipo_muestra}</td><td>${l.nombre_estudio || '-'}</td><td>${l.estado || '-'}</td><td>${l.valor_resultado || 'Pendiente'}</td></tr>
        `).join('');
    } catch (err) {
        console.error('Error al cargar laboratorio:', err);
    }
}

document.getElementById('formLaboratorio').addEventListener('submit', async (e) => {
    e.preventDefault();
    await enviarFormulario('/api/laboratorio', e.target, 'Estudio Registrado');
});

// ==================== 07. MEDICAMENTOS ====================
async function cargarMedicamentos() {
    try {
        const res = await fetch('/api/medicamentos', { headers: headersAuth() });
        const rows = await res.json();
        if (!Array.isArray(rows)) return;
        document.getElementById('tablaMedicamentos').innerHTML = rows.map((m) => `
            <tr><td>${m.nombre}</td><td>${m.presentacion || '-'}</td><td>${m.lote}</td><td>${m.fecha_caducidad ? m.fecha_caducidad.split('T')[0] : '-'}</td><td>${m.existencia}</td></tr>
        `).join('');
    } catch (err) {
        console.error('Error al cargar medicamentos:', err);
    }
}

document.getElementById('formMedicamento').addEventListener('submit', async (e) => {
    e.preventDefault();
    await enviarFormulario('/api/medicamentos', e.target, 'Medicamento Guardado');
});

// ==================== 08. REPORTES Y ARCHIVOS ====================
async function cargarReportes() {
    try {
        const res = await fetch('/api/reportes', { headers: headersAuth() });
        const rows = await res.json();
        if (!Array.isArray(rows)) return;
        document.getElementById('tablaReportes').innerHTML = rows.map((r) => `
            <tr>
                <td>${r.titulo}</td><td>${r.archivo_nombre}</td><td>${r.autor || '-'}</td><td>${new Date(r.fecha_subida).toLocaleString()}</td>
                <td>
                    <button class="btn btn-primary btn-sm" onclick="descargarArchivo('/api/reportes/descargar-servidor/${r.id}', '${r.archivo_nombre}')">Desde Servidor</button>
                    <button class="btn btn-accent btn-sm" onclick="descargarArchivo('/api/reportes/descargar-bd/${r.id}', '${r.archivo_nombre}')">Desde BD</button>
                </td>
            </tr>
        `).join('');
    } catch (err) {
        console.error('Error al cargar reportes:', err);
    }
}

document.getElementById('formArchivo').addEventListener('submit', async (e) => {
    e.preventDefault();
    const formData = new FormData(e.target);
    const res = await fetch('/api/reportes/subir', {
        method: 'POST',
        headers: headersAuth(false),
        body: formData
    });
    const data = await res.json();
    if (res.ok) irConfirmacion('exito', 'Archivo Guardado', data.mensaje);
    else irConfirmacion('error', 'Error al Subir', data.error);
});

async function descargarArchivo(url, nombre) {
    const res = await fetch(url, { headers: headersAuth(false) });
    if (!res.ok) return irConfirmacion('error', 'Error de Descarga', 'No se pudo descargar el archivo.');
    const blob = await res.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = nombre;
    link.click();
}

// ==================== HELPERS ====================
async function enviarFormulario(url, form, tituloExito) {
    const datos = Object.fromEntries(new FormData(form).entries());
    const res = await fetch(url, {
        method: 'POST',
        headers: headersAuth(),
        body: JSON.stringify(datos)
    });
    const data = await res.json();
    if (res.ok) irConfirmacion('exito', tituloExito, data.mensaje);
    else irConfirmacion('error', 'Acción Denegada o Error', data.error);
}

async function eliminarRegistro(url) {
    if (!confirm('¿Seguro que deseas eliminar este registro?')) return;
    const res = await fetch(url, { method: 'DELETE', headers: headersAuth() });
    const data = await res.json();
    if (res.ok) irConfirmacion('exito', 'Registro Eliminado', data.mensaje);
    else irConfirmacion('error', 'Error al Eliminar', data.error);
}

cargarDashboard();
cargarPacientes();
cargarEquipos();
cargarMantenimientos();
cargarPersonal();
cargarLaboratorio();
cargarMedicamentos();
cargarReportes();