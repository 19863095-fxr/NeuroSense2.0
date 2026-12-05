document.addEventListener('DOMContentLoaded', () => {
    lucide.createIcons();

    const GEMINI_API_KEY = "AQ.Ab8RN6J8XncmfVBWZZydyMm6SgNKsSXOWvI0gKQE7QP9YALoDw"; // REEMPLAZAR
    const MODEL_NAME = "gemini-1.5-flash";
    const DB_KEY = 'neurosense_his_db_v2';
    if (!localStorage.getItem(DB_KEY)) localStorage.setItem(DB_KEY, JSON.stringify([]));
    const getCases = () => JSON.parse(localStorage.getItem(DB_KEY));
    const saveCases = (cases) => localStorage.setItem(DB_KEY, JSON.stringify(cases));

    function generateFolio(cases) {
        const d = new Date();
        const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
        let seq = 1, folio;
        do { folio = `NS-${ymd}-${String(seq).padStart(4, '0')}`; seq++; }
        while (cases.some(c => c.id === folio));
        return folio;
    }

    function normalizeSeverity(s) {
        return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    }

    function severityRank(sev) {
        const n = normalizeSeverity(sev);
        if (n === 'CRITICO') return 0;
        if (n === 'MODERADO') return 1;
        return 2;
    }

    let currentUserRole = null;
    let currentBase64Image = null;
    let tempAiResult = null;
    let activeNeuroCaseIndex = -1;
    let stream = null;
    let gpPollingInterval = null;
    let neuroPollingInterval = null;

    document.getElementById('header-date').textContent = new Date().toLocaleDateString('es-SV', 
        { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

    // ==========================================
    // NAVEGACIÓN (3 zonas: auth / shell / patient)
    // ==========================================
    function switchView(viewId) {
        const authView = document.getElementById('view-auth');
        const appShell = document.getElementById('app-shell');
        const patientView = document.getElementById('view-patient-result');
        const internalViews = [
            document.getElementById('view-gp-triage'),
            document.getElementById('view-gp-history'),
            document.getElementById('view-neuro-pacs')
        ];

        // Ocultar todo
        authView.classList.add('hidden');
        authView.classList.remove('active');
        appShell.classList.add('hidden');
        patientView.classList.add('hidden');
        patientView.classList.remove('active');
        internalViews.forEach(v => { v.classList.remove('active'); v.classList.add('hidden'); });

        // Mostrar lo pedido
        if (viewId === 'auth') {
            authView.classList.remove('hidden');
            authView.classList.add('active');
        } else if (viewId === 'patient') {
            patientView.classList.remove('hidden');
            patientView.classList.add('active');
            lucide.createIcons();
        } else {
            appShell.classList.remove('hidden');
            const target = document.getElementById(`view-${viewId}`);
            if (target) { target.classList.remove('hidden'); target.classList.add('active'); }
        }
    }

    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.auth-form-container').forEach(c => c.classList.add('hidden'));
            const t = e.target.closest('.tab-btn');
            t.classList.add('active');
            document.getElementById(t.dataset.target).classList.remove('hidden');
        });
    });

    document.getElementById('theme-toggle').addEventListener('click', () => {
        const html = document.documentElement;
        const isLight = html.getAttribute('data-theme') === 'light';
        html.setAttribute('data-theme', isLight ? 'dark' : 'light');
        const icon = isLight ? 'sun' : 'moon';
        const text = isLight ? 'Modo Claro' : 'Modo Oscuro';
        document.getElementById('theme-toggle').innerHTML = `<i data-lucide="${icon}"></i> <span>${text}</span>`;
        lucide.createIcons();
    });

    document.getElementById('form-login').addEventListener('submit', (e) => {
        e.preventDefault();
        currentUserRole = document.getElementById('login-role').value;
        const userId = document.getElementById('login-id').value;
        document.getElementById('current-user-name').textContent = `Dr. ${userId}`;
        
        if (currentUserRole === 'gp') {
            document.getElementById('current-user-role').textContent = 'Medicina General';
            document.getElementById('nav-gp').classList.remove('hidden');
            document.getElementById('nav-neuro').classList.add('hidden');
            document.getElementById('header-title').textContent = 'Dashboard de Triaje';
            document.getElementById('notif-btn').classList.remove('hidden');
            switchView('gp-triage');
            renderGPHistory();
            updatePendingCriticalPanel();
            startGPPolling();
        } else {
            document.getElementById('current-user-role').textContent = 'Neurología (PACS)';
            document.getElementById('nav-neuro').classList.remove('hidden');
            document.getElementById('nav-gp').classList.add('hidden');
            document.getElementById('header-title').textContent = 'Estación PACS Diagnóstica';
            document.getElementById('notif-btn').classList.add('hidden');
            switchView('neuro-pacs');
            loadNeuroWorklist();
            startNeuroPolling();
        }
    });

    document.querySelectorAll('.nav-item').forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            const target = e.target.closest('.nav-item');
            document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
            target.classList.add('active');
            const view = target.dataset.view;
            if (view === 'gp-triage') { switchView('gp-triage'); updatePendingCriticalPanel(); }
            if (view === 'gp-history') { switchView('gp-history'); renderGPHistory(); }
            if (view === 'neuro-pacs') { switchView('neuro-pacs'); loadNeuroWorklist(); }
        });
    });

    document.getElementById('logout-btn').addEventListener('click', () => {
        stopCamera();
        stopGPPolling();
        stopNeuroPolling();
        document.getElementById('nav-gp').classList.add('hidden');
        document.getElementById('nav-neuro').classList.add('hidden');
        document.getElementById('notif-btn').classList.add('hidden');
        document.getElementById('notif-dropdown').classList.add('hidden');
        switchView('auth');
        currentUserRole = null;
        currentBase64Image = null;
        tempAiResult = null;
        activeNeuroCaseIndex = -1;
        document.getElementById('form-upload-eeg').reset();
        document.getElementById('preview-container').classList.add('hidden');
        document.getElementById('gp-result-content').classList.add('hidden');
        document.getElementById('gp-result-empty').classList.remove('hidden');
        document.getElementById('btn-analyze').disabled = true;
        document.getElementById('pending-critical-panel').classList.add('hidden');
    });

    // ==========================================
    // CAMPANITA / NOTIFICACIONES
    // ==========================================
    const notifBtn = document.getElementById('notif-btn');
    const notifDropdown = document.getElementById('notif-dropdown');
    const notifClose = document.getElementById('notif-close');
    const notifList = document.getElementById('notif-list');

    notifBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (notifDropdown.classList.contains('hidden')) {
            buildNotificationList();
            notifDropdown.classList.remove('hidden');
        } else {
            notifDropdown.classList.add('hidden');
        }
    });
    notifClose.addEventListener('click', () => notifDropdown.classList.add('hidden'));
    document.addEventListener('click', (e) => {
        if (!notifDropdown.classList.contains('hidden') && !e.target.closest('.notification-wrapper')) {
            notifDropdown.classList.add('hidden');
        }
    });

    function buildNotificationList() {
        const cases = getCases();
        const alerts = cases.filter(c => c.severity === 'CRITICO' && (c.status === 'Pendiente Revisión' || (c.status === 'Dictaminado' && !c.responseViewed)));
        notifList.innerHTML = '';
        if (alerts.length === 0) {
            notifList.innerHTML = '<div class="notif-empty">No hay alertas de urgencia pendientes.</div>';
            return;
        }
        alerts.slice().reverse().forEach(c => {
            const isPending = c.status === 'Pendiente Revisión';
            const item = document.createElement('div');
            item.className = `notif-item ${isPending ? 'critical' : ''}`;
            item.innerHTML = `
                <div class="notif-item-header">
                    <strong>${c.patient}</strong>
                    <span>${c.id}</span>
                </div>
                <p>${isPending ? '🔴 Caso crítico en espera de dictamen.' : '✅ Dictamen de urgencia emitido.'}</p>
            `;
            item.addEventListener('click', () => {
                notifDropdown.classList.add('hidden');
                document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
                const tl = document.querySelector('.nav-item[data-view="gp-triage"]');
                if (tl) tl.classList.add('active');
                switchView('gp-triage');
                updatePendingCriticalPanel();
            });
            notifList.appendChild(item);
        });
    }

    function startGPPolling() {
        stopGPPolling();
        gpPollingInterval = setInterval(() => {
            if (currentUserRole === 'gp') {
                updatePendingCriticalPanel();
                if (!notifDropdown.classList.contains('hidden')) buildNotificationList();
            }
        }, 3000);
    }
    function stopGPPolling() { if (gpPollingInterval) clearInterval(gpPollingInterval); gpPollingInterval = null; }
    function startNeuroPolling() {
        stopNeuroPolling();
        neuroPollingInterval = setInterval(() => {
            if (currentUserRole === 'neuro' && activeNeuroCaseIndex === -1) {
                const pacsView = document.getElementById('view-neuro-pacs');
                if (pacsView && pacsView.classList.contains('active')) loadNeuroWorklist();
            }
        }, 5000);
    }
    function stopNeuroPolling() { if (neuroPollingInterval) clearInterval(neuroPollingInterval); neuroPollingInterval = null; }

    function updateNotificationBadge() {
        const badge = document.getElementById('notif-badge');
        const btn = document.getElementById('notif-btn');
        if (!badge || !btn) return;
        const unread = getCases().filter(c => c.severity === 'CRITICO' && (c.status === 'Pendiente Revisión' || (c.status === 'Dictaminado' && !c.responseViewed))).length;
        if (unread > 0) {
            badge.textContent = unread;
            badge.classList.remove('hidden');
            btn.classList.add('has-notification');
        } else {
            badge.classList.add('hidden');
            btn.classList.remove('has-notification');
        }
    }

    function updatePendingCriticalPanel() {
        const panel = document.getElementById('pending-critical-panel');
        if (!panel) return;
        updateNotificationBadge();
        const cases = getCases();
        const responded = cases.filter(c => c.severity === 'CRITICO' && c.status === 'Dictaminado' && !c.responseViewed);
        const waiting = cases.filter(c => c.severity === 'CRITICO' && c.status === 'Pendiente Revisión');

        if (responded.length > 0) {
            const c = responded[responded.length - 1];
            panel.classList.remove('hidden');
            panel.classList.add('responded');
            panel.innerHTML = `
                <div class="critical-response-header">
                    <i data-lucide="alert-triangle" style="width:22px;height:22px;"></i>
                    <strong>DICTAMEN DE URGENCIA RECIBIDO</strong>
                    <span class="font-mono text-sm">${c.id}</span>
                </div>
                <div class="critical-response-body">
                    <p><strong>Paciente:</strong> ${c.patient}</p>
                    <p><strong>Usted es las manos del especialista.</strong> Ejecute las siguientes instrucciones:</p>
                    <div class="critical-instructions-display">${(c.criticalInstructions || c.finalReport || 'Sin instrucciones adicionales.').replace(/</g, '&lt;')}</div>
                </div>
                <div class="critical-response-actions">
                    <button id="btn-mark-viewed" class="btn-danger">Marcar como atendido</button>
                    <button id="btn-view-report" class="btn-secondary">Ver informe completo</button>
                </div>
            `;
            lucide.createIcons();
            document.getElementById('btn-mark-viewed').onclick = () => {
                const all = getCases();
                const idx = all.findIndex(x => x.id === c.id);
                if (idx >= 0) { all[idx].responseViewed = true; saveCases(all); }
                updatePendingCriticalPanel();
                renderGPHistory();
                if (!notifDropdown.classList.contains('hidden')) buildNotificationList();
            };
            document.getElementById('btn-view-report').onclick = () => alert(c.finalReport || 'Sin informe.');
        } else if (waiting.length > 0) {
            const c = waiting[waiting.length - 1];
            panel.classList.remove('hidden');
            panel.classList.remove('responded');
            panel.innerHTML = `
                <div class="pending-critical-content">
                    <i data-lucide="loader-2" class="spin"></i>
                    <div>
                        <strong>CASO CRÍTICO EN ESPERA DE DICTAMEN</strong>
                        <p class="text-sm mt-1">Folio <span class="font-mono">${c.id}</span> — Paciente: <strong>${c.patient}</strong></p>
                        <p class="text-xs mt-1">El neurólogo ha sido alertado con prioridad MÁXIMA.</p>
                    </div>
                </div>
            `;
            lucide.createIcons();
        } else {
            panel.classList.add('hidden');
            panel.classList.remove('responded');
        }
    }

    // ==========================================
    // CÁMARA: CAPTURA DIRECTA (SIN VALIDACIÓN BLOQUEANTE)
    // ==========================================
    const video = document.getElementById('camera-feed');
    const canvas = document.getElementById('capture-canvas');

    document.getElementById('btn-open-camera').addEventListener('click', async () => {
        try {
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                throw new Error('Tu navegador no soporta acceso a la cámara o no estás en HTTPS.');
            }
            stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
                audio: false
            });
            video.srcObject = stream;
            await video.play();

            document.getElementById('scanner-container').classList.remove('hidden');
            document.getElementById('preview-container').classList.add('hidden');
            document.getElementById('btn-analyze').disabled = true;

            updateScannerStatus('Capturando en 3 segundos... Encuadre el EEG');

            setTimeout(() => {
                if (video.videoWidth && video.videoHeight) {
                    const ctx = canvas.getContext('2d');
                    canvas.width = 800;
                    canvas.height = 600;
                    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                    currentBase64Image = canvas.toDataURL('image/jpeg', 0.85);
                    document.getElementById('image-preview').src = currentBase64Image;
                    document.getElementById('preview-container').classList.remove('hidden');
                    document.getElementById('btn-analyze').disabled = false;
                }
                stopCamera();
                document.getElementById('scanner-container').classList.add('hidden');
            }, 3000);
        } catch (err) {
            console.error('Error de cámara:', err);
            let m = 'Error al acceder a la cámara. ';
            if (err.name === 'NotAllowedError') m += 'Permiso denegado.';
            else if (err.name === 'NotFoundError') m += 'No se encontró cámara.';
            else if (err.name === 'NotReadableError') m += 'Cámara en uso por otra app.';
            else m += err.message;
            alert(m);
            stopCamera();
            document.getElementById('scanner-container').classList.add('hidden');
        }
    });

    document.getElementById('btn-cancel-scan').addEventListener('click', () => {
        stopCamera();
        document.getElementById('scanner-container').classList.add('hidden');
    });

    function stopCamera() {
        if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
    }

    function updateScannerStatus(msg) {
        const el = document.getElementById('scanner-status-text');
        if (el) el.innerHTML = `<i data-lucide="loader-2" class="spin"></i> ${msg}`;
        lucide.createIcons();
    }

    // ==========================================
    // SUBIDA DE ARCHIVO (SIN VALIDACIÓN BLOQUEANTE)
    // ==========================================
    document.getElementById('btn-upload-file').addEventListener('click', () => document.getElementById('file-input-hidden').click());
    
    document.getElementById('file-input-hidden').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (!file.type.startsWith('image/')) return alert('Seleccione una imagen válida.');
        
        const reader = new FileReader();
        reader.onload = (ev) => {
            currentBase64Image = ev.target.result;
            document.getElementById('image-preview').src = currentBase64Image;
            document.getElementById('preview-container').classList.remove('hidden');
            document.getElementById('btn-analyze').disabled = false;
        };
        reader.readAsDataURL(file);
    });

    // ==========================================
    // ANÁLISIS CON GEMINI (con override si rechaza)
    // ==========================================
    document.getElementById('form-upload-eeg').addEventListener('submit', async (e) => {
        e.preventDefault();
        const patientName = document.getElementById('gp-patient-name').value;
        if (!currentBase64Image) return alert('Debe capturar o adjuntar un trazado EEG válido.');
        if (!patientName.trim()) return alert('Debe ingresar el nombre del paciente.');

        document.getElementById('loading-overlay').classList.remove('hidden');
        document.getElementById('btn-analyze').disabled = true;

        try {
            const base64Data = currentBase64Image.split(',')[1];
            const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL_NAME}:generateContent?key=${GEMINI_API_KEY}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: getSystemPrompt() }, { inline_data: { mime_type: "image/jpeg", data: base64Data } }] }],
                    generationConfig: { response_mime_type: "application/json" }
                })
            });

            const data = await response.json();
            if (data.error) throw new Error(data.error.message);
            if (!data.candidates?.[0]?.content?.parts?.[0]?.text) throw new Error('Respuesta IA inválida.');

            const resultText = data.candidates[0].content.parts[0].text;
            const cleanJson = resultText.replace(/```json/g, '').replace(/```/g, '').trim();
            const iaResult = JSON.parse(cleanJson);

            if (!iaResult.valido) {
                const continuar = confirm(
                    '⚠️ La IA no reconoció la imagen como un EEG.\n\n' +
                    (iaResult.error || 'Motivo no especificado.') + '\n\n' +
                    '¿Deseas forzar el análisis de todos modos?\n\n' +
                    '(El neurólogo hará la validación clínica final)'
                );
                if (!continuar) {
                    document.getElementById('loading-overlay').classList.add('hidden');
                    document.getElementById('btn-analyze').disabled = false;
                    return;
                }
                iaResult.valido = true;
                iaResult.gravedad = iaResult.gravedad || 'moderado';
                iaResult.hallazgos = iaResult.hallazgos || ['Análisis forzado: la IA no reconoció el formato pero se procesó. Se requiere validación del neurólogo.'];
                iaResult.recomendacion = iaResult.recomendacion || 'Revisión manual por neurología.';
            }

            renderGPResult(iaResult, patientName);
        } catch (error) {
            console.error(error);
            document.getElementById('loading-overlay').classList.add('hidden');
            document.getElementById('btn-analyze').disabled = false;
            
            const continuar = confirm(
                '⚠️ Error de conexión con la IA:\n\n' + error.message + '\n\n' +
                '¿Deseas generar un triaje manual de todos modos?'
            );
            if (continuar) {
                renderGPResult({
                    valido: true,
                    gravedad: 'moderado',
                    hallazgos: ['Análisis manual: la IA no respondió. Se requiere evaluación por neurólogo.'],
                    recomendacion: 'Evaluación por neurología.'
                }, patientName);
            }
        }
    });

    function renderGPResult(iaResult, patientName) {
        document.getElementById('loading-overlay').classList.add('hidden');
        document.getElementById('gp-result-empty').classList.add('hidden');
        document.getElementById('gp-result-content').classList.remove('hidden');

        const sev = normalizeSeverity(iaResult.gravedad);
        const isCritical = sev === 'CRITICO';
        let colorClass = isCritical ? 'bg-critical' : sev === 'MODERADO' ? 'bg-warning' : 'bg-normal';

        const statusBox = document.getElementById('triage-status-box');
        statusBox.className = `mb-4 p-4 border rounded text-center font-bold font-mono text-lg ${colorClass}`;
        statusBox.style.color = '#FFF';
        statusBox.innerHTML = `<i data-lucide="${isCritical ? 'alert-triangle' : 'check-circle'}"></i> CLASIFICACIÓN: ${sev}`;
        lucide.createIcons();

        document.getElementById('gp-findings-list').innerHTML = (iaResult.hallazgos || []).map(h => `<li>${h}</li>`).join('');
        document.getElementById('gp-recommendation').textContent = iaResult.recomendacion || 'Sin recomendación.';

        const rriBtn = document.getElementById('btn-generate-rri');
        if (isCritical) {
            rriBtn.innerHTML = '<i data-lucide="alert-triangle"></i> ACTIVAR PROTOCOLO DE URGENCIA EXPRÉS';
            rriBtn.classList.add('btn-danger');
        } else {
            rriBtn.innerHTML = '<i data-lucide="send-to-back"></i> Generar Referencia (RRI) y Enviar a Neurología';
            rriBtn.classList.remove('btn-danger');
        }
        lucide.createIcons();

        const fallbackDraft = 
`MINISTERIO DE SALUD
DEPARTAMENTO DE NEUROLOGÍA

HALLAZGOS CLÍNICOS:
${(iaResult.hallazgos || []).map(f => '- ' + f).join('\n')}

IMPRESIÓN DIAGNÓSTICA:
- (Sugerido por IA: pendiente de validación por especialista)

PLAN DE TRATAMIENTO:
- ${iaResult.recomendacion || 'Evaluación por neurología.'}`;

        tempAiResult = {
            patient: patientName,
            severity: sev,
            colorClass: colorClass,
            findings: iaResult.hallazgos || [],
            recommendation: iaResult.recomendacion || '',
            borradorInforme: iaResult.borrador_informe || fallbackDraft,
            image: currentBase64Image,
            status: 'Pendiente Revisión',
            date: new Date().toLocaleDateString('es-SV')
        };
    }

    document.getElementById('btn-generate-rri').addEventListener('click', () => {
        const cases = getCases();
        const folio = generateFolio(cases);
        const isCritical = tempAiResult.severity === 'CRITICO';
        cases.push({ ...tempAiResult, id: folio, isCritical, responseViewed: false, citaAsignada: false });
        saveCases(cases);

        if (isCritical) {
            alert(`Folio RRI Generado: ${folio}\n\n🔴 PROTOCOLO DE URGENCIA ACTIVADO\n\nEl neurólogo ha sido alertado con prioridad MÁXIMA.`);
        } else {
            alert(`Folio RRI Generado: ${folio}\n\nSu interconsulta ha sido enviada a la nube.\n\nEl paciente ya NO necesita viajar al hospital central.`);
        }

        document.getElementById('form-upload-eeg').reset();
        document.getElementById('preview-container').classList.add('hidden');
        document.getElementById('gp-result-content').classList.add('hidden');
        document.getElementById('gp-result-empty').classList.remove('hidden');
        currentBase64Image = null;
        tempAiResult = null;
        document.getElementById('btn-analyze').disabled = true;
        document.getElementById('file-input-hidden').value = '';

        updatePendingCriticalPanel();
        renderGPHistory();
    });

    function renderGPHistory() {
        const cases = getCases();
        const tbody = document.getElementById('gp-patients-tbody');
        tbody.innerHTML = '';
        if (cases.length === 0) {
            tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted p-4">No hay registros.</td></tr>';
            return;
        }
        cases.slice().reverse().forEach(c => {
            const tr = document.createElement('tr');
            let statusLabel = 'Pendiente Revisión';
            let statusClass = 'bg-warning';
            if (c.status === 'Dictaminado') {
                statusLabel = c.citaAsignada ? 'Cita Asignada' : 'Cita Pendiente';
                statusClass = c.citaAsignada ? 'bg-normal' : 'bg-warning';
            } else if (c.severity === 'CRITICO') {
                statusLabel = 'Urgencia Pendiente';
            }
            tr.innerHTML = `
                <td class="font-mono">${c.date}</td>
                <td class="font-mono text-accent font-bold">${c.id}</td>
                <td>${c.patient}</td>
                <td><span class="status-badge ${c.colorClass}">${c.severity}</span></td>
                <td><span class="status-badge ${statusClass}">${statusLabel}</span></td>
            `;
            tbody.appendChild(tr);
        });
    }

    // ==========================================
    // PACS NEURÓLOGO
    // ==========================================
    function loadNeuroWorklist() {
        const cases = getCases();
        const inbox = document.getElementById('neuro-inbox');
        inbox.innerHTML = '';
        document.getElementById('neuro-active-viewer').classList.add('hidden');
        document.getElementById('neuro-active-viewer').classList.remove('flex');
        document.getElementById('neuro-empty-viewer').classList.remove('hidden');
        activeNeuroCaseIndex = -1;

        const pending = cases.filter(c => c.status === 'Pendiente Revisión');
        pending.sort((a, b) => severityRank(a.severity) - severityRank(b.severity));

        if (pending.length === 0) {
            inbox.innerHTML = '<div class="empty-state p-4"><i data-lucide="check-circle"></i><p>Bandeja al día</p></div>';
            lucide.createIcons();
            return;
        }

        pending.forEach((c) => {
            const index = cases.findIndex(ci => ci.id === c.id);
            const isCritical = c.severity === 'CRITICO';
            const isModerate = c.severity === 'MODERADO';
            const cls = isCritical ? 'critical' : isModerate ? 'moderate' : '';
            const div = document.createElement('div');
            div.className = `worklist-item ${cls}`;
            div.innerHTML = `
                ${isCritical ? '<div class="critical-label"><i data-lucide="alert-triangle" style="width:12px;height:12px;"></i> URGENCIA</div>' : isModerate ? '<div class="moderate-label">PRIORIDAD</div>' : ''}
                <div class="flex justify-between mb-1">
                    <span class="font-bold text-sm">${c.patient}</span>
                    <span class="font-mono text-xs text-muted">${c.date}</span>
                </div>
                <div class="flex justify-between items-center mt-2">
                    <span class="font-mono text-xs text-accent">${c.id}</span>
                    <span class="status-badge ${c.colorClass}" style="transform: scale(0.85); transform-origin: right;">${c.severity}</span>
                </div>
            `;
            div.addEventListener('click', () => selectNeuroCase(cases, index, div));
            inbox.appendChild(div);
        });
        lucide.createIcons();
    }

    function selectNeuroCase(cases, index, domElement) {
        document.querySelectorAll('.worklist-item').forEach(el => el.classList.remove('selected'));
        domElement.classList.add('selected');
        activeNeuroCaseIndex = index;
        const c = cases[index];
        const isCritical = c.severity === 'CRITICO';

        document.getElementById('neuro-empty-viewer').classList.add('hidden');
        document.getElementById('neuro-active-viewer').classList.remove('hidden');
        document.getElementById('neuro-active-viewer').classList.add('flex');
        
        document.getElementById('v-folio').textContent = c.id;
        document.getElementById('v-name').textContent = c.patient;
        document.getElementById('v-image').src = c.image;
        
        const badge = document.getElementById('v-severity-badge');
        badge.className = `status-badge ${c.colorClass}`;
        badge.textContent = `IA: ${c.severity}`;
        
        document.getElementById('v-ai-findings').innerHTML = (c.findings || []).map(f => `• ${f}<br>`).join('') + `<br><span class="text-muted">Sugerencia: ${c.recommendation || '-'}</span>`;

        document.getElementById('neuro-emergency-banner').classList.toggle('hidden', !isCritical);
        document.getElementById('critical-instructions-panel').classList.toggle('hidden', !isCritical);
        const critTextarea = document.getElementById('critical-instructions');
        critTextarea.disabled = !isCritical;
        critTextarea.value = '';

        const draftReport = c.borradorInforme || 
`MINISTERIO DE SALUD
DEPARTAMENTO DE NEUROLOGÍA

FOLIO RRI: ${c.id}
PACIENTE: ${c.patient}
FECHA TRIAJE: ${c.date}

HALLAZGOS CLÍNICOS:
${(c.findings || []).map(f => '- ' + f).join('\n')}

IMPRESIÓN DIAGNÓSTICA:
-

PLAN DE TRATAMIENTO:
-`;

        const reportArea = document.getElementById('neuro-report');
        reportArea.disabled = false;
        reportArea.value = draftReport;
        document.getElementById('ai-draft-indicator').classList.remove('hidden');

        const appointmentInput = document.getElementById('neuro-appointment-date');
        appointmentInput.value = c.appointmentDate || '';
        appointmentInput.disabled = false;

        document.getElementById('btn-sign-report').disabled = false;
        document.getElementById('btn-sign-report').classList.remove('hidden');

        const btnReception = document.getElementById('btn-send-to-reception');
        if (!isCritical) {
            btnReception.classList.remove('hidden');
            btnReception.disabled = false;
        } else {
            btnReception.classList.add('hidden');
            btnReception.disabled = true;
        }
        lucide.createIcons();
    }

    document.getElementById('btn-sign-report').addEventListener('click', () => {
        if (activeNeuroCaseIndex === -1) return;
        const cases = getCases();
        const c = cases[activeNeuroCaseIndex];
        const wasCritical = c.severity === 'CRITICO';
        
        cases[activeNeuroCaseIndex].status = 'Dictaminado';
        cases[activeNeuroCaseIndex].finalReport = document.getElementById('neuro-report').value;
        cases[activeNeuroCaseIndex].appointmentDate = document.getElementById('neuro-appointment-date').value || null;
        
        if (wasCritical) {
            cases[activeNeuroCaseIndex].criticalInstructions = document.getElementById('critical-instructions').value || '';
            cases[activeNeuroCaseIndex].citaAsignada = false;
        } else {
            cases[activeNeuroCaseIndex].citaAsignada = !!cases[activeNeuroCaseIndex].appointmentDate;
        }
        saveCases(cases);
        
        let msg = '';
        if (wasCritical) msg = 'Dictamen de urgencia firmado. Las instrucciones han sido enviadas INMEDIATAMENTE al médico general.';
        else if (cases[activeNeuroCaseIndex].citaAsignada) msg = 'Dictamen firmado y cita de seguimiento asignada.';
        else msg = 'Dictamen firmado. El caso será enviado a Recepción para asignar cita.';
        alert(msg);
        resetNeuroViewer();
    });

    document.getElementById('btn-send-to-reception').addEventListener('click', () => {
        if (activeNeuroCaseIndex === -1) return;
        const cases = getCases();
        if (cases[activeNeuroCaseIndex].severity === 'CRITICO') return;
        cases[activeNeuroCaseIndex].status = 'Dictaminado';
        cases[activeNeuroCaseIndex].finalReport = document.getElementById('neuro-report').value;
        cases[activeNeuroCaseIndex].appointmentDate = null;
        cases[activeNeuroCaseIndex].citaAsignada = false;
        cases[activeNeuroCaseIndex].derivadoRecepcion = true;
        saveCases(cases);
        alert('El caso ha sido derivado a Recepción y Citas para asignar fecha.');
        resetNeuroViewer();
    });

    function resetNeuroViewer() {
        document.getElementById('neuro-active-viewer').classList.remove('flex');
        document.getElementById('neuro-active-viewer').classList.add('hidden');
        document.getElementById('neuro-empty-viewer').classList.remove('hidden');
        document.getElementById('neuro-report').value = '';
        document.getElementById('neuro-report').disabled = true;
        document.getElementById('neuro-appointment-date').value = '';
        document.getElementById('neuro-appointment-date').disabled = true;
        document.getElementById('btn-sign-report').disabled = true;
        document.getElementById('btn-send-to-reception').classList.add('hidden');
        document.getElementById('btn-send-to-reception').disabled = true;
        document.getElementById('neuro-emergency-banner').classList.add('hidden');
        document.getElementById('critical-instructions-panel').classList.add('hidden');
        document.getElementById('ai-draft-indicator').classList.add('hidden');
        activeNeuroCaseIndex = -1;
        loadNeuroWorklist();
    }

    // ==========================================
    // PORTAL PACIENTE
    // ==========================================
    document.getElementById('form-patient').addEventListener('submit', (e) => {
        e.preventDefault();
        const folio = document.getElementById('patient-folio').value.trim().toUpperCase();
        const c = getCases().find(x => x.id === folio);
        if (!c) {
            alert('El folio ingresado no existe. Verifique el formato NS-YYYYMMDD-XXXX.');
            return;
        }
        document.getElementById('pr-folio').textContent = c.id;
        document.getElementById('pr-name').textContent = c.patient;
        
        const stEl = document.getElementById('pr-status');
        let statusText = c.status;
        let statusClass = c.status === 'Dictaminado' ? 'bg-normal' : 'bg-warning';
        if (c.status === 'Dictaminado' && !c.citaAsignada && c.severity !== 'CRITICO') {
            statusText = 'Dictaminado (Cita Pendiente)';
        }
        stEl.textContent = statusText;
        stEl.className = `status-badge ${statusClass}`;

        const emergencyBox = document.getElementById('pr-emergency-box');
        if (c.severity === 'CRITICO') {
            emergencyBox.classList.remove('hidden');
            if (c.status === 'Dictaminado') {
                emergencyBox.innerHTML = `
                    <div class="emergency-banner">
                        <i data-lucide="alert-triangle"></i>
                        <div>
                            <strong>CASO ATENDIDO POR URGENCIA</strong>
                            <p class="text-xs mt-1">Instrucciones del especialista:</p>
                            <div style="background:rgba(0,0,0,0.25);padding:0.6rem 0.8rem;border-radius:6px;margin-top:0.5rem;font-family:var(--font-data);font-size:0.8rem;white-space:pre-wrap;">${(c.criticalInstructions || c.finalReport || 'Siga las indicaciones del personal médico.').replace(/</g, '&lt;')}</div>
                        </div>
                    </div>
                `;
            } else {
                emergencyBox.innerHTML = `
                    <div class="emergency-banner">
                        <i data-lucide="alert-triangle"></i>
                        <div>
                            <strong>CASO EN PROCESO DE URGENCIA</strong>
                            <p class="text-xs mt-1">Permanezca en su unidad de salud y siga las indicaciones del personal médico.</p>
                        </div>
                    </div>
                `;
            }
        } else {
            emergencyBox.classList.add('hidden');
            emergencyBox.innerHTML = '';
        }

        const admissionBox = document.getElementById('pr-admission-box');
        if (c.severity === 'CRITICO' && c.status === 'Dictaminado') {
            admissionBox.classList.remove('hidden');
            admissionBox.innerHTML = `
                <div class="admission-header">
                    <i data-lucide="shield-check" style="width:22px;height:22px;"></i>
                    <strong>INGRESO DIRECTO AUTORIZADO</strong>
                </div>
                <p>Al llegar al hospital, <strong>no pase por sala de espera</strong>. Diríjase a <strong>UCI Neurológica</strong>.</p>
            `;
        } else {
            admissionBox.classList.add('hidden');
            admissionBox.innerHTML = '';
        }

        const citaPendienteBox = document.getElementById('pr-cita-pendiente-box');
        if (c.status === 'Dictaminado' && !c.citaAsignada && c.severity !== 'CRITICO') {
            citaPendienteBox.classList.remove('hidden');
        } else {
            citaPendienteBox.classList.add('hidden');
        }

        const apptBox = document.getElementById('pr-appointment-box');
        if (c.status === 'Dictaminado' && c.appointmentDate) {
            apptBox.classList.remove('hidden');
            document.getElementById('pr-appointment').textContent = c.appointmentDate;
        } else {
            apptBox.classList.add('hidden');
        }

        if (c.status === 'Dictaminado') {
            document.getElementById('pr-report-box').classList.remove('hidden');
            document.getElementById('pr-report-text').textContent = c.finalReport;
        } else {
            document.getElementById('pr-report-box').classList.add('hidden');
        }
        switchView('patient');
    });

    document.getElementById('btn-patient-back').addEventListener('click', () => {
        document.getElementById('form-patient').reset();
        switchView('auth');
    });

    // ==========================================
    // PROMPT DE SISTEMA
    // ==========================================
    function getSystemPrompt() {
        return "Eres NeuroSense-IA, un asistente clínico HealthTech experto en neurofisiología, implementado en un PACS del sistema de salud pública. " +
            "Tu tarea es analizar imágenes de trazados de Electroencefalogramas (EEG) y clasificar el riesgo clínico para priorización de interconsultas médicas.\n\n" +
            "CRITERIOS DE ACEPTACIÓN (sé PERMISIVO):\n" +
            "- Trazados de ondas cerebrales, aunque la imagen esté borrosa, arrugada, con poco contraste, con marca de agua, o sea foto de pantalla.\n" +
            "- Capturas de software de EEG con canales (Fp1, Fp2, C3, C4, etc.).\n" +
            "- Fotografías de impresiones de EEG tomadas con celular.\n" +
            "- Imágenes de escáner cerebral (TAC, RM, PET) con cortes anatómicos.\n" +
            "- Mapas de calor cerebrales, topografías EEG.\n\n" +
            "CRITERIOS DE RECHAZO (solo si es EVIDENTE):\n" +
            "- Paisajes, comida, animales, objetos, memes, selfies.\n" +
            "- Documentos de texto sin gráficos.\n" +
            "- Radiografías de tórax o huesos.\n\n" +
            "REGLA DE ORO: si tienes duda, ACEPTA (valido: true). Es preferible que el neurólogo descarte una imagen dudosa a que un paciente se quede sin análisis.\n\n" +
            "FORMATO DE SALIDA (JSON ESTRICTO, sin markdown):\n" +
            "{\n" +
            '  "valido": true,\n' +
            '  "gravedad": "critico | moderado | leve",\n' +
            '  "hallazgos": ["hallazgo 1", "hallazgo 2"],\n' +
            '  "recomendacion": "recomendación para el médico general",\n' +
            '  "borrador_informe": "MINISTERIO DE SALUD\\nDEPARTAMENTO DE NEUROLOGÍA\\n\\nHALLAZGOS CLÍNICOS:\\n- [hallazgo]\\n\\nIMPRESIÓN DIAGNÓSTICA:\\n[diagnóstico]\\n\\nPLAN DE TRATAMIENTO:\\n- [acción]"\n' +
            "}\n\n" +
            "Si NO es válido: {\"valido\": false, \"error\": \"motivo breve\"}";
    }

});
