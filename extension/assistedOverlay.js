/**
 * =========================================================================
 * 🛠️ ASSISTED OVERLAY SCRIPT (MODO ASISTIDO INTERACTIVO)
 * INVERSIONES FB PARTS - RASTREADOR CHROME EXTENSION (MV3)
 * =========================================================================
 * 
 * Se inyecta en la pestaña del portal de encomiendas cuando el usuario hace clic
 * en "🔍 Resolver / Ver en Portal" para guías en VERIFICAR_MANUAL o con Captcha.
 */

(function () {
    // Evitar inyecciones duplicadas
    if (document.getElementById('fbparts-assisted-overlay')) {
        return;
    }

    const datos = window.__FB_PARTS_ASISTIDO__ || {
        guia: '',
        agencia: 'Encomienda',
        idAgencia: '',
        pedidoId: '',
        cliente: 'Cliente'
    };

    const guia = datos.guia || '';
    const agencia = datos.agencia || 'Encomienda';
    const idAgencia = (datos.idAgencia || agencia).toLowerCase();
    const pedidoId = datos.pedidoId || '';
    const cliente = datos.cliente || 'Cliente';

    // 1. DETECTAR SI LA PÁGINA YA CONTIENE EL RESULTADO DEL RASTREO (POST-RECARGA / ZOOM / TURNSTILE)
    const bodyText = (document.body ? (document.body.innerText || document.body.textContent) : '') || '';
    let yaTieneResultado = false;
    if (idAgencia.includes('tealca')) {
        // En Tealca: PROHIBIDO evaluar el bodyText global (la leyenda fija superior siempre contiene "Entregado")
        const contTealca = document.getElementById('resultDataTraking') || document.querySelector('.tracking-table, .tracking-table-responsive');
        const filasT = contTealca ? contTealca.querySelectorAll('.tracking-row, .tracking-table-responsive, table tr') : [];
        yaTieneResultado = (filasT.length > 0) || Boolean(document.querySelector('#statusNumberTraking.visible-status'));
    } else if (idAgencia.includes('correios')) {
        const contCorr = document.querySelector('#ver-mais-timeline, .linha_status, .step, #resultado');
        yaTieneResultado = Boolean(contCorr && (contCorr.innerText || '').trim().length > 30);
    } else if (idAgencia.includes('usps') || idAgencia.includes('fedex') || idAgencia.includes('ups') || idAgencia.includes('dhl') || idAgencia.includes('17track')) {
        yaTieneResultado = /\b(delivered|in\s+transit|out\s+for\s+delivery|arrived\s+at\s+facility|departed\s+facility|entregado|en\s+tr[aá]nsito|customs|objeto\s+entregue|encaminhado)\b/i.test(bodyText) && bodyText.length > 180;
    } else {
        const regexEncabezado = /informaci[oó]n\s+del\s+env[ií]o/i;
        yaTieneResultado = regexEncabezado.test(bodyText) || 
            (/\b(entregad[oa]s?|recibid[oa]s?\s+conforme|en\s+ciudad\s+destino|en\s+oficina|disponible\s+para\s+retiro|en\s+camino|en\s+tr[aá]nsito)\b/i.test(bodyText) && bodyText.length > 250);
    }

    // 2. INTENTO DE AUTO-RELLENO EN EL DOM (SOLO SI AÚN NO SE HA DETECTADO EL RESULTADO)
    let autoFilled = false;
    if (!yaTieneResultado) {
        try {
            const inputSelectors = [
                "#form-field-nro_guia",
                "input[name*='nro_guia' i]",
                "input[name*='guia' i]",
                "input[name*='codigo' i]",
                "input[name*='tracking' i]",
                "input[name='busqueda']",
                "input[name='objeto']",
                "input#objeto",
                "input#tracking-input",
                "input[name='tLabels']",
                "input#trackingNumber",
                "input#c-tracking-input",
                "input#stApp_trackingNumber",
                "input[placeholder*='guia' i]",
                "input[placeholder*='nro' i]",
                "input[placeholder*='código' i]",
                "input#busqueda",
                "input#codigo",
                "input#tracking",
                "input[type='text']",
                "input[type='search']"
            ];

            let targetInput = null;
            for (const sel of inputSelectors) {
                const el = document.querySelector(sel);
                if (el && el.offsetParent !== null) {
                    targetInput = el;
                    break;
                }
            }
            if (!targetInput) {
                targetInput = document.querySelector("input[type='text'], input:not([type='hidden']):not([type='radio']):not([type='checkbox'])");
            }

            if (targetInput && guia) {
                targetInput.focus();
                const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                if (nativeSetter) {
                    nativeSetter.call(targetInput, guia);
                } else {
                    targetInput.value = guia;
                }
                targetInput.dispatchEvent(new Event('input', { bubbles: true }));
                targetInput.dispatchEvent(new Event('change', { bubbles: true }));
                autoFilled = true;
            }

            // Si es Zoom, pre-marcar radio ENVÍOS para facilitar la acción
            if (idAgencia.includes('zoom')) {
                const allRadios = Array.from(document.querySelectorAll("input[type='radio']"));
                for (const r of allRadios) {
                    const labelTxt = (r.closest('label')?.innerText || r.nextElementSibling?.innerText || r.value || '').toUpperCase();
                    if (labelTxt.includes('ENVIO') || labelTxt.includes('ENVÍO')) {
                        r.checked = true;
                        try { r.click(); } catch(e) {}
                        r.dispatchEvent(new Event('change', { bubbles: true }));
                        break;
                    }
                }
            }
        } catch (eAuto) {
            console.warn("[FB Parts Asistido] Aviso en auto-relleno:", eAuto);
        }
    }

    // 3. CREACIÓN DEL CONTENEDOR FLOTANTE CON ESTILOS CORPORATIVOS
    const overlay = document.createElement('div');
    overlay.id = 'fbparts-assisted-overlay';
    overlay.setAttribute('style', `
        position: fixed !important;
        bottom: 20px !important;
        right: 20px !important;
        width: 370px !important;
        max-width: calc(100vw - 30px) !important;
        background: #ffffff !important;
        color: #1e293b !important;
        border: 2px solid ${yaTieneResultado ? '#10b981' : '#5e8877'} !important;
        border-radius: 12px !important;
        box-shadow: 0 10px 32px rgba(0, 0, 0, 0.35) !important;
        font-family: 'Roboto', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
        font-size: 13px !important;
        line-height: 1.4 !important;
        z-index: 2147483647 !important;
        overflow: hidden !important;
        transition: all 0.25s ease !important;
        box-sizing: border-box !important;
    `);

    // Instrucciones dinámicas según transportista y estatus de pantalla
    let instruccionHtml = '';
    if (yaTieneResultado) {
        instruccionHtml = `
            <div style="background: #ecfdf5; border: 1.5px solid #10b981; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; font-size: 12px; color: #065f46; font-weight: 600; display: flex; align-items: center; gap: 8px; box-shadow: 0 2px 6px rgba(16, 185, 129, 0.15);">
                <span style="font-size: 18px; flex-shrink: 0;">✅</span>
                <span>¡Resultado detectado en pantalla! Presiona <b>Listo para guardar en Firebase</b>.</span>
            </div>
        `;
    } else if (idAgencia.includes('zoom')) {
        instruccionHtml = `
            <div style="background: #fef3c7; border: 1px solid #fde68a; border-radius: 6px; padding: 8px 10px; margin-bottom: 10px; font-size: 11.5px; color: #92400e;">
                <b>📋 Pasos en ZOOMTrack:</b><br>
                1. Asegúrate de marcar el radio <b>ENVÍOS</b>.<br>
                2. Completa la verificación (Turnstile / Captcha) si aparece.<br>
                3. Haz clic en el botón <b>RASTREAR &gt;</b>.<br>
                4. Al recargar con el estatus, pulsa <b>Listo para guardar en Firebase</b>.
            </div>
        `;
    } else if (idAgencia.includes('tealca')) {
        instruccionHtml = `
            <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 6px; padding: 8px 10px; margin-bottom: 10px; font-size: 11.5px; color: #065f46;">
                <b>📋 Pasos en Tealca:</b><br>
                1. Resuelve el Captcha si la página lo solicita.<br>
                2. Haz clic en <b>Rastrear / Buscar</b>.<br>
                3. Al visualizarse el resultado, pulsa <b>Listo para guardar en Firebase</b>.
            </div>
        `;
    } else if (idAgencia.includes('mrw')) {
        instruccionHtml = `
            <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px; padding: 8px 10px; margin-bottom: 10px; font-size: 11.5px; color: #991b1b;">
                <b>📋 Pasos en MRW:</b><br>
                1. Completa la verificación o código de seguridad.<br>
                2. Al ver la información de entrega, pulsa <b>Listo para guardar en Firebase</b>.
            </div>
        `;
    } else if (idAgencia.includes('usps') || idAgencia.includes('fedex') || idAgencia.includes('ups') || idAgencia.includes('dhl') || idAgencia.includes('correios') || idAgencia.includes('17track')) {
        instruccionHtml = `
            <div style="background: #f0f9ff; border: 1px solid #7dd3fc; border-radius: 6px; padding: 8px 10px; margin-bottom: 10px; font-size: 11.5px; color: #0369a1;">
                <b>✈️ Importación Internacional (${agencia}):</b><br>
                1. Resuelve cualquier Captcha si el portal lo solicita.<br>
                2. Cuando veas el historial en pantalla, pulsa <b>Listo para guardar en Firebase</b>.<br>
                3. Los datos sensibles se anonimizarán automáticamente antes de publicarse.
            </div>
        `;
    } else {
        instruccionHtml = `
            <div style="background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; margin-bottom: 10px; font-size: 11.5px; color: #334155;">
                <b>📋 Modo Asistido:</b><br>
                Completa la consulta en pantalla y haz clic en <b>Listo para guardar en Firebase</b> cuando veas el estado.
            </div>
        `;
    }

    const autoFilledNotice = (!yaTieneResultado && autoFilled) 
        ? `<div style="font-size: 11px; color: #15803d; margin-bottom: 8px; display: flex; align-items: center; gap: 4px;">
             <span>✨</span> <span>Número <b>${guia}</b> auto-rellenado en el buscador.</span>
           </div>`
        : '';

    overlay.innerHTML = `
        <!-- Encabezado Corporativo -->
        <div style="background: linear-gradient(135deg, #385723 0%, #283f19 100%); color: #ffffff; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #5e8877;">
            <div style="display: flex; align-items: center; gap: 8px;">
                <span style="font-size: 16px;">🔍</span>
                <div>
                    <div style="font-weight: 800; font-size: 12.5px; letter-spacing: 0.5px; text-transform: uppercase;">F&amp;B PARTS • MODO ASISTIDO</div>
                    <div style="font-size: 10.5px; color: #d1fae5;">Resolución de Guías de Envío</div>
                </div>
            </div>
            <button id="fbparts-btn-cerrar" type="button" style="background: rgba(255,255,255,0.15); border: none; color: #ffffff; width: 24px; height: 24px; border-radius: 50%; cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: bold; line-height: 1;">✕</button>
        </div>

        <!-- Cuerpo del Asistente -->
        <div id="fbparts-body-content" style="padding: 12px 14px; background: #ffffff;">
            <!-- Ficha de Datos -->
            <div style="background: #eef3f0; border-radius: 6px; padding: 8px 10px; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center;">
                <div>
                    <div style="font-size: 10.5px; font-weight: 700; color: #5e8877; text-transform: uppercase;">${agencia}</div>
                    <div style="font-size: 14px; font-weight: 800; color: #0f172a; font-family: monospace;">${guia || 'Sin número'}</div>
                </div>
                <div style="text-align: right;">
                    <div style="font-size: 10px; color: #64748b;">PEDIDO</div>
                    <div style="font-size: 12px; font-weight: 700; color: #385723;">#${pedidoId || 'N/A'}</div>
                </div>
            </div>

            ${autoFilledNotice}
            ${instruccionHtml}

            <!-- Botones de Acción -->
            <div id="fbparts-actions-row" style="display: flex; flex-direction: column; gap: 8px;">
                <button type="button" id="fbparts-btn-leer-actualizar" style="
                    background: ${yaTieneResultado ? '#15803d' : '#385723'};
                    color: #ffffff;
                    border: none;
                    border-radius: 6px;
                    padding: 10px 14px;
                    font-size: 13px;
                    font-weight: 700;
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    gap: 6px;
                    box-shadow: ${yaTieneResultado ? '0 4px 12px rgba(21, 128, 61, 0.35)' : '0 3px 8px rgba(56, 87, 35, 0.25)'};
                    transition: all 0.15s ease;
                ">
                    <span>✅</span> <span>${yaTieneResultado ? 'Listo para guardar en Firebase' : 'Listo, Leer y Actualizar'}</span>
                </button>
                <div style="display: flex; justify-content: space-between; align-items: center; font-size: 11px;">
                    <span style="color: #64748b;">Cliente: <b>${cliente}</b></span>
                    <a href="javascript:void(0)" id="fbparts-link-cancelar" style="color: #94a3b8; text-decoration: underline; cursor: pointer;">Cancelar</a>
                </div>
            </div>

            <!-- Contenedor de Resultado / Éxito (Oculto inicialmente) -->
            <div id="fbparts-result-box" style="display: none; margin-top: 10px; border-radius: 6px; padding: 10px; font-size: 12px;"></div>
        </div>
    `;

    document.body.appendChild(overlay);

    // 3. EXTRACTORES ESPECIALIZADOS DE DOM (TEALCA, ZOOM Y GENÉRICO)

    /**
     * Parsea fecha/hora de un evento para determinar orden cronológico real
     */
    function parseFechaEventoExt(fechaStr, horaStr) {
        const str = `${fechaStr || ''} ${horaStr || ''}`.trim();
        if (!str) return null;
        const mDMY = str.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
        if (mDMY) {
            const p1 = parseInt(mDMY[1], 10);
            const p2 = parseInt(mDMY[2], 10);
            let y = parseInt(mDMY[3], 10);
            if (y < 100) y += 2000;
            // Soportar DD/MM/YYYY y M/D/YYYY (cuando p2 > 12)
            let day = p1, month = p2 - 1;
            if (p2 > 12 && p1 <= 12) { day = p2; month = p1 - 1; }
            let hr = mDMY[4] ? parseInt(mDMY[4], 10) : 0;
            const min = mDMY[5] ? parseInt(mDMY[5], 10) : 0;
            const sec = mDMY[6] ? parseInt(mDMY[6], 10) : 0;
            const ampm = (mDMY[7] || '').toUpperCase();
            if (ampm === 'PM' && hr < 12) hr += 12;
            if (ampm === 'AM' && hr === 12) hr = 0;
            const dt = new Date(y, month, day, hr, min, sec);
            if (!isNaN(dt.getTime())) return dt.getTime();
        }
        const dtFallback = new Date(str);
        return isNaN(dtFallback.getTime()) ? null : dtFallback.getTime();
    }

    function obtenerUltimoEventoCronologicoExt(eventos) {
        if (!Array.isArray(eventos) || eventos.length === 0) return null;
        if (eventos.length === 1) return eventos[0];
        const tsPrimero = parseFechaEventoExt(eventos[0].fecha, eventos[0].hora);
        const tsUltimo = parseFechaEventoExt(eventos[eventos.length - 1].fecha, eventos[eventos.length - 1].hora);
        if (tsPrimero !== null && tsUltimo !== null) {
            return tsPrimero > tsUltimo ? eventos[0] : eventos[eventos.length - 1];
        }
        // Si no hay fechas comparables, verificar si el primer elemento ya dice "entregado" o "tienda destino" mientras el último dice "creada"/"origen"
        const norm0 = `${eventos[0].estatus || ''} ${eventos[0].ubicacion || ''}`.toLowerCase();
        const normLast = `${eventos[eventos.length - 1].estatus || ''} ${eventos[eventos.length - 1].ubicacion || ''}`.toLowerCase();
        if (/cread[oa]|tienda origen|recibido en origen/.test(normLast) && !/cread[oa]|tienda origen/.test(norm0)) {
            return eventos[0];
        }
        return eventos[eventos.length - 1];
    }

    function evaluarEstadoDesdeUltimoEventoExt(eventos) {
        const ultimo = obtenerUltimoEventoCronologicoExt(eventos);
        if (!ultimo) return null;
        const rawDesc = [ultimo.estatus, ultimo.ubicacion, ultimo.oficina].filter(Boolean).join(' — ').trim();
        const norm = rawDesc.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

        if (/entregad[oa]|retirad[oa]\s+por\s+(el\s+)?(cliente|destinatario)|entrega\s+efectiva|entrega\s+efectuada|recibido\s+conforme/.test(norm)) {
            return { estado: 'entregado', estadoEstandar: 'ENTREGADO', resumen: rawDesc, ultimoEvento: ultimo };
        }
        if (/tienda\s+destino|recepcion\s+en\s+tienda|oficina\s+destino|sucursal\s+destino|disponible\s+para\s+(el\s+)?retiro|listo\s+para\s+(el\s+)?retiro|en\s+taquilla|en\s+sucursal|por\s+retirar/.test(norm)) {
            return { estado: 'en_sucursal', estadoEstandar: 'LISTO_RETIRO', resumen: rawDesc, ultimoEvento: ultimo };
        }
        return null;
    }

    /**
     * Extractor seguro para Tealca en el DOM
     * REGLA ESTRICTA: NUNCA buscar "Entregado" en document.body.innerText global.
     * Extrae exclusivamente las filas reales dentro de la tabla de resultados bajo ESTATUS GUÍA
     * (columnas: CÓDIGO, ESTADO, CIUDAD, ZONA, ESTATUS).
     */
    function extraerDatosTealcaDOM(numGuiaBuscada = '') {
        const contenedor = document.getElementById('resultDataTraking') ||
                           document.querySelector('.tracking-table, .tracking-table-responsive')?.parentElement ||
                           document.getElementById('statusNumberTraking')?.parentElement;

        if (!contenedor) {
            return { encontrado: false, error: 'Contenedor de resultados de Tealca no encontrado en el DOM' };
        }

        const errorEl = contenedor.querySelector('.tracking-error-message, .error-content');
        if (errorEl && errorEl.innerText.trim().length > 0) {
            return {
                encontrado: false,
                noExiste: true,
                error: errorEl.innerText.trim() || 'Guía sin resultados en Tealca'
            };
        }

        const filasDesktop = Array.from(contenedor.querySelectorAll('.tracking-table .tracking-row'));
        const filasMobile = Array.from(contenedor.querySelectorAll('.tracking-table-responsive'));
        const detallesTracking = Array.from(contenedor.querySelectorAll('.tracking-status-detail'));
        const filasExtraidas = [];

        if (filasDesktop.length > 0) {
            filasDesktop.forEach((row, idx) => {
                const colCodigo = (row.querySelector('.tracking-code')?.innerText || '').trim();
                const colEstado = (row.querySelector('.tracking-state')?.innerText || '').trim();
                const colCiudad = (row.querySelector('.tracking-city')?.innerText || '').trim();
                const colZona = (row.querySelector('.tracking-source-name')?.innerText || '').trim();
                const colEstatusEl = row.querySelector('.tracking-status .texto') || row.querySelector('.tracking-status');
                const colEstatus = (colEstatusEl ? colEstatusEl.innerText : '').trim();

                if (colCodigo || colEstatus || colCiudad) {
                    filasExtraidas.push({
                        codigo: colCodigo,
                        estado: colEstado,
                        ciudad: colCiudad,
                        zona: colZona,
                        estatus: colEstatus,
                        rawIndex: idx
                    });
                }
            });
        } else if (filasMobile.length > 0) {
            filasMobile.forEach((card, idx) => {
                const campos = Array.from(card.querySelectorAll('.campos-responsive .camp')).map(c => c.innerText.trim().toUpperCase());
                const valores = Array.from(card.querySelectorAll('.valor-responsive .val'));

                let colCodigo = '';
                let colEstado = '';
                let colCiudad = '';
                let colZona = '';
                let colEstatus = '';

                campos.forEach((campo, cIdx) => {
                    const valEl = valores[cIdx];
                    const valTxt = (valEl ? (valEl.querySelector('.texto')?.innerText || valEl.innerText) : '').trim();
                    if (campo.includes('CÓDIGO') || campo.includes('CODIGO')) colCodigo = valTxt;
                    else if (campo.includes('ESTADO')) colEstado = valTxt;
                    else if (campo.includes('CIUDAD')) colCiudad = valTxt;
                    else if (campo.includes('ZONA')) colZona = valTxt;
                    else if (campo.includes('ESTATUS')) colEstatus = valTxt;
                });

                if (!colEstatus && valores.length >= 5) {
                    colCodigo = valores[0]?.innerText.trim() || '';
                    colEstado = valores[1]?.innerText.trim() || '';
                    colCiudad = valores[2]?.innerText.trim() || '';
                    colZona = valores[3]?.innerText.trim() || '';
                    colEstatus = (valores[4]?.querySelector('.texto')?.innerText || valores[4]?.innerText || '').trim();
                }

                if (colCodigo || colEstatus || colCiudad) {
                    filasExtraidas.push({
                        codigo: colCodigo,
                        estado: colEstado,
                        ciudad: colCiudad,
                        zona: colZona,
                        estatus: colEstatus,
                        rawIndex: idx
                    });
                }
            });
        }

        if (filasExtraidas.length === 0) {
            const trs = Array.from(contenedor.querySelectorAll('table tr')).slice(1);
            trs.forEach((tr, idx) => {
                const tds = Array.from(tr.querySelectorAll('td')).map(td => td.innerText.trim());
                if (tds.length >= 5) {
                    filasExtraidas.push({
                        codigo: tds[0],
                        estado: tds[1],
                        ciudad: tds[2],
                        zona: tds[3],
                        estatus: tds[4],
                        rawIndex: idx
                    });
                }
            });
        }

        if (filasExtraidas.length === 0) {
            return { encontrado: false, error: 'No se encontraron filas activas en la tabla de Tealca' };
        }

        // Extraer eventos detallados sin duplicados (desktop + mobile)
        const eventosDetallados = [];
        const eventosVistos = new Set();
        detallesTracking.forEach((det) => {
            const items = Array.from(det.querySelectorAll('.rastreo-detalle, .flex-detalle, .flex-detalle-first, .flex-detalle-last, .flex-one'));
            items.forEach((item) => {
                const statusTxt = (item.querySelector('.text-color')?.innerText || '').trim();
                const descTxt = (item.querySelector('.text-description')?.innerText || '').trim();
                let fecha = '';
                let desc = descTxt;
                const parts = descTxt.split(/\s*-\s*/);
                if (parts.length >= 2 && /\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}/.test(parts[0])) {
                    fecha = parts[0].trim();
                    desc = parts.slice(1).join(' - ').trim();
                }

                const clave = `${statusTxt.toUpperCase()}|${fecha.toUpperCase()}|${desc.toUpperCase()}`;
                if ((statusTxt || descTxt) && !eventosVistos.has(clave)) {
                    eventosVistos.add(clave);
                    eventosDetallados.push({
                        paso: eventosDetallados.length + 1,
                        fecha: fecha,
                        hora: '',
                        estatus: statusTxt || 'Movimiento',
                        ubicacion: desc || '',
                        oficina: ''
                    });
                }
            });
        });

        // Seleccionar última fila activa
        let filaSeleccionada = filasExtraidas[filasExtraidas.length - 1];
        if (numGuiaBuscada) {
            const limpiaBuscada = numGuiaBuscada.toString().trim().toLowerCase();
            const coincidente = filasExtraidas.find(f => (f.codigo || '').toLowerCase().includes(limpiaBuscada));
            if (coincidente) filaSeleccionada = coincidente;
        }

        const estatusRaw = (filaSeleccionada.estatus || '').trim();
        const estatusUpper = estatusRaw.toUpperCase();

        // Mapeo estricto:
        // "En tienda" -> en_origen
        // "En tránsito" -> en_transito
        // "En oficina destino" / "Disponible" -> en_sucursal
        // "Entregado" -> entregado
        let estadoNormalizado = 'en_transito';
        let estadoEstandar = 'EN_TRANSITO';
        let resumen = `En tránsito (${filaSeleccionada.ciudad || filaSeleccionada.estado || 'Tealca'})`;

        if (estatusUpper.includes('TIENDA') || estatusUpper.includes('ORIGEN') || estatusUpper.includes('RECIBIDO')) {
            estadoNormalizado = 'en_origen';
            estadoEstandar = 'EN_ORIGEN';
            resumen = `Recibido en agencia Tealca (${filaSeleccionada.zona || filaSeleccionada.ciudad || 'Origen'})`;
        } else if (estatusUpper.includes('TRÁNSITO') || estatusUpper.includes('TRANSITO') || estatusUpper.includes('CAMINO') || estatusUpper.includes('RUTA')) {
            estadoNormalizado = 'en_transito';
            estadoEstandar = 'EN_TRANSITO';
            resumen = `En tránsito hacia destino (${filaSeleccionada.ciudad || 'En ruta'})`;
        } else if (estatusUpper.includes('OFICINA DESTINO') || estatusUpper.includes('DISPONIBLE') || estatusUpper.includes('DESTINO') || estatusUpper.includes('TAQUILLA')) {
            estadoNormalizado = 'en_sucursal';
            estadoEstandar = 'LISTO_RETIRO';
            resumen = `Disponible para retiro en taquilla/oficina destino (${filaSeleccionada.ciudad || filaSeleccionada.zona || 'Destino'})`;
        } else if (estatusUpper.includes('ENTREGADO') || estatusUpper.includes('ENTREGADA')) {
            estadoNormalizado = 'entregado';
            estadoEstandar = 'ENTREGADO';
            resumen = `Entregado al cliente (Confirmado por Tealca en ${filaSeleccionada.ciudad || 'Destino'})`;
        }

        let historialMovimientos = [];
        if (eventosDetallados.length > 0) {
            historialMovimientos = eventosDetallados;
        } else {
            filasExtraidas.forEach((f, idx) => {
                const fEstatus = (f.estatus || '').trim();
                const fUbicacion = [f.ciudad, f.estado].filter(Boolean).join(', ');
                historialMovimientos.push({
                    paso: idx + 1,
                    fecha: new Date().toLocaleDateString('es-VE'),
                    hora: '',
                    estatus: fEstatus || 'Actualización de Estatus',
                    ubicacion: fUbicacion || 'Sede Tealca',
                    oficina: f.zona || ''
                });
            });
        }

        // Validación por último evento cronológico detallado (corrige Tealca cuando resumen dice "En tránsito" pero ya llegó a tienda destino o fue entregado)
        if (estadoNormalizado !== 'entregado' && eventosDetallados.length > 0) {
            const overrideEvt = evaluarEstadoDesdeUltimoEventoExt(eventosDetallados);
            if (overrideEvt) {
                if (overrideEvt.estado === 'entregado') {
                    estadoNormalizado = 'entregado';
                    estadoEstandar = 'ENTREGADO';
                    resumen = overrideEvt.resumen || resumen;
                } else if (overrideEvt.estado === 'en_sucursal' && (estadoNormalizado === 'en_transito' || estadoNormalizado === 'en_origen')) {
                    estadoNormalizado = 'en_sucursal';
                    estadoEstandar = 'LISTO_RETIRO';
                    resumen = overrideEvt.resumen || resumen;
                }
            }
        }

        return {
            encontrado: true,
            carrier: 'tealca',
            codigoGuia: filaSeleccionada.codigo || numGuiaBuscada,
            estado: estadoNormalizado,
            estadoEstandar: estadoEstandar,
            resumen: resumen,
            ciudad: filaSeleccionada.ciudad,
            estadoRegion: filaSeleccionada.estado,
            zona: filaSeleccionada.zona,
            estatusColumna: estatusRaw,
            filas: filasExtraidas,
            historialMovimientos: historialMovimientos
        };
    }

    /**
     * Extractor seguro para Zoom en el DOM
     * Extrae todas las filas de la tabla de movimientos como historialMovimientos:
     * [{ paso, fecha, hora, estatus, ubicacion, oficina }] (ordenado cronológicamente).
     */
    function extraerDatosZoomDOM(numGuiaBuscada = '') {
        const tables = Array.from(document.querySelectorAll('table'));
        let trackingTable = null;

        for (const t of tables) {
            const text = t.innerText.toUpperCase();
            if ((text.includes('FECHA') || text.includes('PASO') || text.includes('HORA')) &&
                (text.includes('ESTATUS') || text.includes('DESCRIPCI') || text.includes('EVENTO') || text.includes('UBICACI'))) {
                trackingTable = t;
                break;
            }
        }

        if (!trackingTable && tables.length > 0) {
            trackingTable = tables.reduce((prev, curr) => curr.querySelectorAll('tr').length > prev.querySelectorAll('tr').length ? curr : prev, tables[0]);
        }

        const movimientos = [];
        if (trackingTable) {
            const rows = Array.from(trackingTable.querySelectorAll('tr'));
            let colPaso = -1, colFecha = -1, colHora = -1, colEstatus = -1, colUbicacion = -1, colOficina = -1;

            const headerCells = Array.from(rows[0]?.querySelectorAll('th, td') || []);
            headerCells.forEach((cell, idx) => {
                const h = cell.innerText.trim().toUpperCase();
                if (h === '#' || h.includes('PASO')) colPaso = idx;
                else if (h.includes('FECHA')) colFecha = idx;
                else if (h.includes('HORA')) colHora = idx;
                else if (h.includes('ESTATUS') || h.includes('DESCRIPCI') || h.includes('ESTADO') || h.includes('EVENTO')) colEstatus = idx;
                else if (h.includes('UBICACI') || h.includes('CIUDAD')) colUbicacion = idx;
                else if (h.includes('OFICINA') || h.includes('TAQUILLA') || h.includes('AGENCIA')) colOficina = idx;
            });

            const dataRows = rows.filter(r => r.querySelectorAll('td').length >= 3);
            dataRows.forEach((r, idx) => {
                const tds = Array.from(r.querySelectorAll('td')).map(td => td.innerText.trim());

                let paso = colPaso !== -1 ? tds[colPaso] : (idx + 1);
                let fecha = colFecha !== -1 ? tds[colFecha] : '';
                let hora = colHora !== -1 ? tds[colHora] : '';
                let estatus = colEstatus !== -1 ? tds[colEstatus] : '';
                let ubicacion = colUbicacion !== -1 ? tds[colUbicacion] : '';
                let oficina = colOficina !== -1 ? tds[colOficina] : '';

                if (!fecha || !estatus) {
                    tds.forEach((val) => {
                        if (/\d{2}[\/\-]\d{2}[\/\-]\d{4}/.test(val) && !fecha) fecha = val;
                        else if (/\d{1,2}:\d{2}(\s*[AaPp][Mm])?/.test(val) && !hora) hora = val;
                        else if (/ENTREGAD|TRANSIT|TAQUILLA|OFICINA|RECIBID|RETIRAD|RUTA|REPARTO/i.test(val) && !estatus) estatus = val;
                        else if (/CARACAS|VALENCIA|MARACAY|BARQUISIMETO|MARACAIBO|PUERTO|SAN|LA /i.test(val) && !ubicacion) ubicacion = val;
                    });
                    if (!estatus && tds.length >= 3) estatus = tds[2];
                    if (!ubicacion && tds.length >= 4) ubicacion = tds[3];
                    if (!oficina && tds.length >= 5) oficina = tds[4];
                }

                if (estatus || fecha || ubicacion) {
                    movimientos.push({
                        paso: parseInt(paso, 10) || (idx + 1),
                        fecha: fecha || '',
                        hora: hora || '',
                        estatus: estatus || 'Movimiento registrado',
                        ubicacion: ubicacion || '',
                        oficina: oficina || ''
                    });
                }
            });
        }

        const bodyText = (document.body ? document.body.innerText : '') || '';
        const seccionTracking = bodyText.substring(bodyText.search(/informaci[oó]n\s+del\s+env[ií]o/i) > -1 ? bodyText.search(/informaci[oó]n\s+del\s+env[ií]o/i) : 0);

        let estadoNormalizado = 'en_transito';
        let estadoEstandar = 'EN_TRANSITO';
        let resumen = 'En tránsito hacia destino (Zoom)';

        const hayEntregado = /\b(entregad[oa]\s+al\s+cliente|retirad[oa]\s+por\s+destinatario|entregad[oa]s?|recibid[oa]s?\s+conforme|delivered|signed\s+by)\b/i.test(seccionTracking) ||
                             movimientos.some(m => /\b(entregad[oa]|recibid[oa]|retirad[oa])\b/i.test(m.estatus));

        const hayListoRetiro = /\b(disponible\s+para\s+(el\s+)?retiro|en\s+taquilla|en\s+oficina\s+destino|ready\s+for\s+pick-?up)\b/i.test(seccionTracking) ||
                               movimientos.some(m => /\b(taquilla|oficina\s+destino|disponible)\b/i.test(m.estatus));

        if (hayEntregado) {
            estadoNormalizado = 'entregado';
            estadoEstandar = 'ENTREGADO';
            const matchRec = seccionTracking.match(/recibid[oa]\s+por\s*:?\s*([A-Za-z\s]+)/i);
            resumen = matchRec ? `Entregado (Recibió: ${matchRec[1].trim().substring(0, 30)})` : 'Entregado al cliente (Confirmado por Zoom)';
        } else if (hayListoRetiro) {
            estadoNormalizado = 'en_sucursal';
            estadoEstandar = 'LISTO_RETIRO';
            resumen = 'Disponible para retiro en oficina/taquilla destino Zoom';
        } else {
            estadoNormalizado = 'en_transito';
            estadoEstandar = 'EN_TRANSITO';
            resumen = 'En tránsito hacia destino (Zoom)';
        }

        // Validación de seguridad por último evento cronológico detallado en Zoom
        if (movimientos.length > 0) {
            const overrideZoom = evaluarEstadoDesdeUltimoEventoExt(movimientos);
            if (overrideZoom) {
                if (overrideZoom.estado === 'entregado') {
                    estadoNormalizado = 'entregado';
                    estadoEstandar = 'ENTREGADO';
                    if (overrideZoom.resumen) resumen = overrideZoom.resumen;
                } else if (overrideZoom.estado === 'en_sucursal' && estadoNormalizado !== 'entregado') {
                    estadoNormalizado = 'en_sucursal';
                    estadoEstandar = 'LISTO_RETIRO';
                    if (overrideZoom.resumen) resumen = overrideZoom.resumen;
                }
            }
        }

        return {
            encontrado: true,
            carrier: 'zoom',
            codigoGuia: numGuiaBuscada,
            estado: estadoNormalizado,
            estadoEstandar: estadoEstandar,
            resumen: resumen,
            historialMovimientos: movimientos
        };
    }

    function extraerTextoLimpioResultado() {
        try {
            const overlayEl = document.getElementById('fbparts-assisted-overlay');
            if (overlayEl) overlayEl.style.display = 'none';

            const textoCompleto = (document.body ? (document.body.innerText || document.body.textContent) : '') || '';
            if (overlayEl) overlayEl.style.display = 'block';
            return textoCompleto.trim();
        } catch (e) {
            console.warn("[FB Parts Asistido] Error extrayendo texto del DOM:", e);
            return (document.body ? (document.body.innerText || document.body.textContent) : '') || '';
        }
    }

    // 4. EVENTOS DE INTERACCIÓN
    const btnCerrar = overlay.querySelector('#fbparts-btn-cerrar');
    const linkCancelar = overlay.querySelector('#fbparts-link-cancelar');
    const btnLeerActualizar = overlay.querySelector('#fbparts-btn-leer-actualizar');
    const resultBox = overlay.querySelector('#fbparts-result-box');
    const actionsRow = overlay.querySelector('#fbparts-actions-row');

    function cerrarOverlay() {
        overlay.style.opacity = '0';
        overlay.style.transform = 'translateY(15px)';
        setTimeout(() => overlay.remove(), 250);
        try {
            chrome.runtime.sendMessage({
                action: 'CANCELAR_MODO_ASISTIDO',
                tipo: 'CANCELAR_MODO_ASISTIDO'
            }).catch(() => {});
        } catch (e) {}
    }

    btnCerrar?.addEventListener('click', cerrarOverlay);
    linkCancelar?.addEventListener('click', cerrarOverlay);

    btnLeerActualizar?.addEventListener('click', async () => {
        btnLeerActualizar.disabled = true;
        btnLeerActualizar.style.background = '#475569';
        btnLeerActualizar.innerHTML = `<span>⏳</span> <span>Leyendo datos y actualizando Firebase...</span>`;

        let datosEstructurados = null;
        let textoExtraido = '';

        const urlActual = window.location.href.toLowerCase();
        const esTealca = idAgencia.includes('tealca') || urlActual.includes('tealca');
        const esZoom = idAgencia.includes('zoom') || urlActual.includes('zoom');

        if (esTealca) {
            datosEstructurados = extraerDatosTealcaDOM(guia);
            textoExtraido = datosEstructurados.resumen || '';
        } else if (esZoom) {
            datosEstructurados = extraerDatosZoomDOM(guia);
            textoExtraido = extraerTextoLimpioResultado();
        } else {
            // Extractor universal para MRW, Handling, Intercargo, RLU, UPS, DHL, USPS, FedEx, Correios y 17TRACK
            textoExtraido = extraerTextoLimpioResultado();
            const movimientos = [];
            const vistosEvt = new Set();
            const agregarEvt = (fecha, hora, estatus, ubicacion) => {
                const st = String(estatus || '').replace(/\s+/g, ' ').trim();
                const ub = String(ubicacion || '').replace(/\s+/g, ' ').trim();
                if (!st || st.length < 3) return;
                const key = `${fecha}|${st.toUpperCase()}`;
                if (!vistosEvt.has(key)) {
                    vistosEvt.add(key);
                    movimientos.push({
                        paso: movimientos.length + 1,
                        fecha: fecha || '',
                        hora: hora || '',
                        estatus: st.substring(0, 160),
                        ubicacion: ub.substring(0, 100),
                        oficina: agencia
                    });
                }
            };

            const tablas = Array.from(document.querySelectorAll('table'));
            tablas.forEach(t => {
                const filas = Array.from(t.querySelectorAll('tr')).filter(r => r.querySelectorAll('td').length >= 2);
                filas.forEach((r) => {
                    const tds = Array.from(r.querySelectorAll('td')).map(td => td.innerText.trim()).filter(Boolean);
                    if (tds.length >= 2) {
                        const fecha = tds.find(v => /\d{1,4}[\/\-]\d{1,2}[\/\-]\d{2,4}/.test(v)) || '';
                        const hora = tds.find(v => /\d{1,2}:\d{2}/.test(v)) || '';
                        const estatus = tds.find(v => v !== fecha && v !== hora) || tds[0];
                        const ubicacion = tds.find(v => v !== fecha && v !== hora && v !== estatus) || '';
                        agregarEvt(fecha, hora, estatus, ubicacion);
                    }
                });
            });

            if (movimientos.length === 0) {
                const bloques = Array.from(document.querySelectorAll('.step, .linha_status, .yqcr-ps, [class*="timeline"] li, [class*="event"], [class*="checkpoint"], [class*="shipment"] li, .thPanalAction li'));
                bloques.forEach(b => {
                    const rawB = (b.innerText || '').trim();
                    if (rawB.length < 10 || rawB.length > 420) return;
                    const mF = rawB.match(/(\d{1,4}[\/\-]\d{1,2}[\/\-]\d{2,4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/);
                    const mH = rawB.match(/(\d{1,2}:\d{2}(?:\s*(?:AM|PM))?)/i);
                    const linesB = rawB.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
                    agregarEvt(mF ? mF[1] : '', mH ? mH[1] : '', linesB[0] || rawB, linesB[1] || '');
                });
            }

            if (movimientos.length > 0) {
                datosEstructurados = {
                    encontrado: true,
                    carrier: idAgencia,
                    codigoGuia: guia,
                    historialMovimientos: movimientos
                };
            }
        }

        chrome.runtime.sendMessage({
            action: 'PROCESAR_RESULTADO_ASISTIDO',
            tipo: 'PROCESAR_RESULTADO_ASISTIDO',
            textoExtraido,
            datosEstructurados,
            guia,
            pedidoId,
            agencia
        }, (respuesta) => {
            if (chrome.runtime.lastError || !respuesta || !respuesta.ok) {
                btnLeerActualizar.disabled = false;
                btnLeerActualizar.style.background = '#dc2626';
                btnLeerActualizar.innerHTML = `<span>⚠️</span> <span>Reintentar Lectura</span>`;
                resultBox.style.display = 'block';
                resultBox.style.background = '#fef2f2';
                resultBox.style.color = '#991b1b';
                resultBox.style.border = '1px solid #fecaca';
                resultBox.innerHTML = `<b>Error al procesar:</b> ${respuesta?.error || chrome.runtime.lastError?.message || 'Sin respuesta del background'}`;
                return;
            }

            actionsRow.style.display = 'none';

            // Mostrar caja de resultado
            resultBox.style.display = 'block';
            const estado = respuesta.estado || 'VERIFICAR_MANUAL';
            const resumen = respuesta.resumen || 'Estado actualizado';

            let estadoColor = '#0369a1';
            let estadoBg = '#e0f2fe';
            let iconEstado = '🚚';

            if (estado === 'ENTREGADO') {
                estadoColor = '#15803d';
                estadoBg = '#dcfce7';
                iconEstado = '🎉';
            } else if (estado === 'NOVEDAD' || estado === 'VERIFICAR_MANUAL') {
                estadoColor = '#b45309';
                estadoBg = '#fef3c7';
                iconEstado = '⚠️';
            }

            let avisoPedido = '';
            if (respuesta.pedidoEntregado) {
                avisoPedido = `<div style="margin-top: 6px; padding: 6px 8px; background: #15803d; color: #ffffff; border-radius: 4px; font-weight: 700; font-size: 11.5px;">
                    🎉 ¡Pedido #${pedidoId} completado y marcado como ENTREGADO en Firebase!
                </div>`;
            } else if (respuesta.pedidoEnCasillero) {
                avisoPedido = `<div style="margin-top: 6px; padding: 6px 8px; background: #b45309; color: #ffffff; border-radius: 4px; font-weight: 700; font-size: 11.5px;">
                    📦 ¡Repuesto de importación recibido en Casillero / Listo para Despacho!
                </div>`;
            }

            let botonSiguienteHtml = '';
            if (respuesta.siguienteGuia) {
                botonSiguienteHtml = `
                    <button type="button" id="fbparts-btn-siguiente" style="
                        background: #385723;
                        color: #ffffff;
                        border: none;
                        border-radius: 6px;
                        padding: 8px 12px;
                        font-size: 12px;
                        font-weight: 700;
                        cursor: pointer;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        gap: 6px;
                        flex: 1;
                    ">
                        <span>➡️</span> <span>Siguiente Guía (${respuesta.siguienteGuia.numero})</span>
                    </button>
                `;
            }

            resultBox.style.background = estadoBg;
            resultBox.style.color = estadoColor;
            resultBox.style.border = `1.5px solid ${estadoColor}`;
            resultBox.innerHTML = `
                <div style="font-weight: 800; font-size: 13px; display: flex; align-items: center; gap: 6px; margin-bottom: 4px;">
                    <span>${iconEstado}</span> <span>ESTADO DETECTADO: ${estado}</span>
                </div>
                <div style="font-size: 11.5px; margin-bottom: 8px;">${resumen}</div>
                ${avisoPedido}
                <div style="display: flex; gap: 8px; margin-top: 10px;">
                    ${botonSiguienteHtml}
                    <button type="button" id="fbparts-btn-cerrar-tab" style="
                        background: #334155;
                        color: #ffffff;
                        border: none;
                        border-radius: 6px;
                        padding: 8px 12px;
                        font-size: 12px;
                        font-weight: 700;
                        cursor: pointer;
                        flex: 1;
                    ">✕ Cerrar Pestaña</button>
                </div>
            `;

            // Acción Cerrar Pestaña
            overlay.querySelector('#fbparts-btn-cerrar-tab')?.addEventListener('click', () => {
                chrome.runtime.sendMessage({ action: 'CERRAR_TAB_ACTUAL', tipo: 'CERRAR_TAB_ACTUAL' });
            });

            // Acción Siguiente Guía
            overlay.querySelector('#fbparts-btn-siguiente')?.addEventListener('click', () => {
                const sig = respuesta.siguienteGuia;
                if (sig) {
                    chrome.runtime.sendMessage({
                        action: 'ABRIR_ASISTIDO',
                        tipo: 'ABRIR_ASISTIDO',
                        guia: sig.numero,
                        agencia: sig.agencia,
                        pedidoId: sig.pedidoId,
                        cliente: sig.cliente,
                        url: sig.urlRastreo
                    });
                    // Cerrar la pestaña actual al abrir la siguiente
                    chrome.runtime.sendMessage({ action: 'CERRAR_TAB_ACTUAL', tipo: 'CERRAR_TAB_ACTUAL' });
                }
            });
        });
    });
})();
