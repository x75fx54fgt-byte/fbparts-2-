/**
 * =========================================================================
 * 🚀 BACKGROUND SERVICE WORKER (MANIFEST V3)
 * INVERSIONES FB PARTS - RASTREADOR AUTOMÁTICO DE GUÍAS DE ENVÍO
 * =========================================================================
 */

import {
    CARRIERS_CONFIG,
    ESTADOS_ESTANDAR,
    detectarCarrier,
    construirUrlRastreo,
    normalizarEstatus
} from './config/carriers.js';

// Configuración de Firebase
const FIREBASE_CONFIG = {
    apiKey: "AIzaSyC9bOFYHL68yoksRU9G2dwLSxCfMrSW-ew",
    projectId: "fb-parts-app"
};
const FIRESTORE_BASE_URL = `https://firestore.googleapis.com/v1/projects/${FIREBASE_CONFIG.projectId}/databases/(default)/documents`;

// Control de ejecución global
let _rastreoEnProgreso = false;
let _cancelarRastreo = false;
let _tabActivaId = null;
let _esperaTimeoutId = null;
let _activeAbortController = null;
let _ultimoInicioRastreoTimestamp = 0;

// Storage para sesiones en memoria (tabId persistente durante recargas de página)
const sessionStore = chrome.storage.session || chrome.storage.local;

/**
 * =========================================================================
 * 🎯 CLASIFICADOR UNIFICADO DE ESTATUS (EVALUACIÓN ESTRICTA)
 * 1. ENTREGADO (Prioridad Máxima Absoluta)
 * 2. NOVEDAD
 * 3. LISTO_RETIRO
 * 4. EN_TRANSITO
 * 5. VERIFICAR_MANUAL
 * =========================================================================
 */
export function clasificarEstatus(textoCrudo) {
    if (!textoCrudo || typeof textoCrudo !== 'string') {
        return {
            estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
            detalle: 'Sin respuesta del portal',
            resumen: 'Sin respuesta del portal'
        };
    }

    const txt = textoCrudo.toUpperCase();
    console.log("Texto leído contiene ENTREGADO:", txt.includes("ENTREGADO"));

    // 1. PRIORIDAD MÁXIMA: ENTREGADO
    // Si la pantalla o historial contiene "ENTREGADO AL CLIENTE", "ENTREGADO", etc.,
    // SIEMPRE prevalece sobre estados anteriores como taquilla u oficina.
    if (/ENTREGADO AL CLIENTE|\bENTREGAD[OA]S?\b|DELIVERED|RETIRAD[OA] POR DESTINATARIO|RECIBID[OA] CONFORME|ENTREGA EFECTUADA|SIGNED BY/.test(txt)) {
        return {
            estado: ESTADOS_ESTANDAR.ENTREGADO,
            detalle: 'Entregado al cliente',
            resumen: 'Entregado al cliente'
        };
    }

    // 2. SEGUNDA PRIORIDAD: NOVEDAD (Devuelto, Retenido, Dirección Incorrecta, Exception)
    if (/DEVUELT[OA]S?|DEVOLUCI[OÓ]N|RETENID[OA]S?|DIRECCI[OÓ]N INCORRECTA|EXCEPTION|SINIESTRO|EXTRAV[IÍ]O|ON HOLD|AVER[IÍ]A|DA[ÑN]AD[OA]/.test(txt)) {
        return {
            estado: ESTADOS_ESTANDAR.NOVEDAD,
            detalle: 'Novedad o retención detectada',
            resumen: 'Novedad o retención detectada'
        };
    }

    // 3. TERCERA PRIORIDAD: LISTO_RETIRO (Disponible para retiro, en taquilla, oficina destino)
    if (/DISPONIBLE PARA (EL )?RETIRO|EN TAQUILLA|EN OFICINA DESTINO|EN CIUDAD DESTINO|READY FOR PICK-?UP|POR RETIRAR/.test(txt)) {
        return {
            estado: ESTADOS_ESTANDAR.LISTO_RETIRO,
            detalle: 'Disponible para retiro en oficina/taquilla',
            resumen: 'Disponible para retiro en oficina/taquilla'
        };
    }

    // 4. CUARTA PRIORIDAD: EN_TRANSITO (En camino, en tránsito, despachado, en ruta)
    if (/EN CAMINO|EN TR[AÁ]NSITO|DESPACHAD[OA]|IN TRANSIT|EN RUTA|EN VIAJE|RECEPCI[OÓ]N EN OFICINA/.test(txt)) {
        return {
            estado: ESTADOS_ESTANDAR.EN_TRANSITO,
            detalle: 'En tránsito hacia destino',
            resumen: 'En tránsito hacia destino'
        };
    }

    // 5. QUINTA PRIORIDAD: VERIFICAR_MANUAL
    return {
        estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
        detalle: 'Estatus no concluyente (Verificar en portal)',
        resumen: 'Estatus no concluyente (Verificar en portal)'
    };
}

/**
 * =========================================================================
 * 🗃️ GUARDADO Y DEDUPLICACIÓN ESTRICTA EN HISTORIAL RECIENTE
 * Cada número de guía solo aparece una sola vez en el popup con su estado más reciente.
 * =========================================================================
 */
export async function guardarEnHistorial(registro) {
    try {
        const numReg = String(registro.numero || registro.guia || '').trim().toUpperCase();
        const storageSnap = await chrome.storage.local.get(['historialReciente']);
        let historial = storageSnap.historialReciente || [];

        // Deduplicar: eliminar cualquier entrada previa con el mismo número de guía
        historial = historial.filter(item => {
            const numItem = String(item.numero || item.guia || '').trim().toUpperCase();
            return numItem && numReg ? numItem !== numReg : true;
        });

        historial.unshift(registro);
        historial = historial.slice(0, 50);

        await chrome.storage.local.set({
            historialReciente: historial,
            ultimoRastreoTimestamp: new Date().toISOString()
        });

        enviarMensajePopup({
            tipo: 'ACTUALIZACION_HISTORIAL',
            item: registro,
            historial
        });

        return historial;
    } catch (e) {
        console.error("Error en guardarEnHistorial:", e);
        return [];
    }
}

// =========================================================================
// 1. HELPERS DE FIRESTORE REST API (LIVIANOS Y NATIVOS PARA SERVICE WORKER)
// =========================================================================

function parseFirestoreValue(val) {
    if (!val || typeof val !== 'object') return null;
    if ('stringValue' in val) return val.stringValue;
    if ('integerValue' in val) return parseInt(val.integerValue, 10);
    if ('doubleValue' in val) return parseFloat(val.doubleValue);
    if ('booleanValue' in val) return val.booleanValue;
    if ('timestampValue' in val) return val.timestampValue;
    if ('nullValue' in val) return null;
    if ('mapValue' in val) {
        const obj = {};
        for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
            obj[k] = parseFirestoreValue(v);
        }
        return obj;
    }
    if ('arrayValue' in val) {
        return (val.arrayValue.values || []).map(parseFirestoreValue);
    }
    return null;
}

function parseFirestoreDoc(doc) {
    if (!doc || !doc.fields) return null;
    const res = { id: doc.name.split('/').pop(), _docName: doc.name };
    for (const [key, valObj] of Object.entries(doc.fields)) {
        res[key] = parseFirestoreValue(valObj);
    }
    return res;
}

function toFirestoreValue(val) {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'string') return { stringValue: val };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') {
        if (Number.isInteger(val)) return { integerValue: val.toString() };
        return { doubleValue: val };
    }
    if (Array.isArray(val)) {
        return { arrayValue: { values: val.map(toFirestoreValue) } };
    }
    if (typeof val === 'object') {
        const fields = {};
        for (const [k, v] of Object.entries(val)) {
            fields[k] = toFirestoreValue(v);
        }
        return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
}

/**
 * Valida si un número de guía y su agencia corresponden a una encomienda pública válida.
 * Excluye códigos internos de motorizado (ej. MOTJ-7109, MOT) y entregas directas/locales.
 */
function esGuiaValidaParaRastreo(numeroGuia, agenciaTexto) {
    if (!numeroGuia || typeof numeroGuia !== 'string') return false;
    const num = numeroGuia.trim().toUpperCase();
    if (!num || num === 'S/N' || num === 'N/A' || num === '-' || num === '0') return false;

    // 1. Ignorar completamente códigos internos de motorizado / traslado a agencia (MOTJ, MOT)
    if (num.startsWith('MOTJ') || num.includes('MOT')) {
        return false;
    }

    // 2. Ignorar si la agencia o método de envío es motorizado o retiro local
    const ag = (agenciaTexto || '').toLowerCase().trim();
    if (ag.includes('motorizado') || ag === 'motorizado caracas' || ag.includes('delivery local') || ag.includes('retiro en tienda') || ag.includes('retiro local')) {
        return false;
    }

    return true;
}

/**
 * Consulta pedidos activos desde Firestore
 * Filtro estricto: descarta pedidos cerrados (Entregado, Anulado, Cancelado, Devuelto)
 * y descarta códigos de motorizados (MOTJ, MOT, motorizado caracas).
 */
async function obtenerPedidosPendientesFirestore() {
    try {
        const url = `${FIRESTORE_BASE_URL}/pedidos?pageSize=100&key=${FIREBASE_CONFIG.apiKey}`;
        const resp = await fetch(url);
        if (!resp.ok) {
            console.error("Error al consultar pedidos en Firestore:", resp.status, resp.statusText);
            return [];
        }
        const data = await resp.json();
        const docs = data.documents || [];
        const pedidos = docs.map(parseFirestoreDoc).filter(Boolean);

        // Filtrar pedidos estrictamente pendientes de encomienda pública
        return pedidos.filter(ped => {
            const estadoGlobal = (ped.estado || '').toLowerCase().trim();
            if (['entregado', 'anulado', 'cancelado', 'devuelto'].includes(estadoGlobal)) {
                return false;
            }

            // Verificar si tiene guías de encomienda en guiasEnvio
            if (Array.isArray(ped.guiasEnvio) && ped.guiasEnvio.length > 0) {
                return ped.guiasEnvio.some(g => {
                    const estatusRastreo = (g.estadoRastreo || '').toUpperCase().trim();
                    if (estatusRastreo === ESTADOS_ESTANDAR.ENTREGADO) return false;
                    return esGuiaValidaParaRastreo(g.numero, g.agencia || ped.agenciaEnvio || ped.envio);
                });
            }

            // O si tiene tracking clásico de agencia pública (NUNCA trackingMotorizado)
            const tracking = ped.tracking || ped.ultimaGuiaAsignada;
            const envioTexto = (ped.envio || ped.agenciaEnvio || '').toLowerCase().trim();
            const esEncomienda = !envioTexto.includes('motorizado') && !envioTexto.includes('retiro') && !envioTexto.includes('local');
            return Boolean(tracking && esEncomienda && esGuiaValidaParaRastreo(tracking, envioTexto));
        });
    } catch (e) {
        console.error("Fallo obteniendo pedidos de Firestore:", e);
        return [];
    }
}

/**
 * Actualiza los campos de un pedido en Firestore mediante PATCH
 */
async function actualizarPedidoFirestore(docId, camposActualizados, fieldPaths) {
    try {
        const params = new URLSearchParams();
        fieldPaths.forEach(fp => params.append('updateMask.fieldPaths', fp));
        params.append('key', FIREBASE_CONFIG.apiKey);

        const url = `${FIRESTORE_BASE_URL}/pedidos/${docId}?${params.toString()}`;
        const fields = {};
        for (const [k, v] of Object.entries(camposActualizados)) {
            fields[k] = toFirestoreValue(v);
        }

        const resp = await fetch(url, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields })
        });

        if (!resp.ok) {
            const errTxt = await resp.text();
            console.error(`Error actualizando pedido ${docId} en Firestore:`, errTxt);
            return false;
        }
        return true;
    } catch (e) {
        console.error(`Excepción actualizando pedido ${docId}:`, e);
        return false;
    }
}

/**
 * Guarda o actualiza un documento sanitizado en la colección `tracking_publico/{codigoGuia}`
 * Protección estricta de privacidad: NUNCA incluye teléfono, dirección exacta ni precios.
 */
async function sincronizarTrackingPublico({ codigoGuia, pedido, carrier, normalizado, datosEstructurados }) {
    if (!codigoGuia) return false;
    try {
        const guiaLimpia = encodeURIComponent(String(codigoGuia).trim());
        const url = `${FIRESTORE_BASE_URL}/tracking_publico/${guiaLimpia}?key=${FIREBASE_CONFIG.apiKey}`;

        const carrierNombre = carrier?.nombre || (typeof carrier === 'string' ? carrier : 'Encomienda');
        let courierTipo = 'ENCOMIENDA';
        const cLower = carrierNombre.toLowerCase();
        if (cLower.includes('zoom')) courierTipo = 'ZOOM';
        else if (cLower.includes('tealca')) courierTipo = 'TEALCA';
        else if (cLower.includes('motorizado') || cLower.includes('delivery')) courierTipo = 'DELIVERY CARACAS';
        else if (cLower.includes('mrw')) courierTipo = 'MRW';
        else if (cLower.includes('handling')) courierTipo = 'HANDLING';
        else if (cLower.includes('intercargo')) courierTipo = 'INTERCARGO';
        else if (cLower.includes('rlu')) courierTipo = 'RLU CARGO';
        else if (cLower.includes('dhl')) courierTipo = 'DHL';
        else if (cLower.includes('ups')) courierTipo = 'UPS';

        let clienteSanitizado = 'Cliente F&B';
        if (pedido?.cliente) {
            const parts = pedido.cliente.trim().split(/\s+/);
            if (parts.length >= 2) {
                clienteSanitizado = `${parts[0]} ${parts[1][0]}.`;
            } else {
                clienteSanitizado = parts[0];
            }
        }

        let estadoClave = 'en_transito';
        const estatusEstandar = (datosEstructurados?.estadoEstandar || normalizado?.estado || '').toUpperCase();
        const estatusCodigo = (datosEstructurados?.estado || '').toLowerCase();

        if (estatusCodigo === 'entregado' || estatusEstandar === ESTADOS_ESTANDAR.ENTREGADO) {
            estadoClave = 'entregado';
        } else if (estatusCodigo === 'en_sucursal' || estatusEstandar === ESTADOS_ESTANDAR.LISTO_RETIRO || estatusEstandar === 'EN_SUCURSAL') {
            estadoClave = 'en_sucursal';
        } else if (estatusCodigo === 'en_origen' || estatusEstandar === 'EN_ORIGEN') {
            estadoClave = 'en_origen';
        } else {
            estadoClave = 'en_transito';
        }

        const movimientosCrudos = (datosEstructurados?.historialMovimientos && datosEstructurados.historialMovimientos.length > 0)
            ? datosEstructurados.historialMovimientos
            : (normalizado?.historialMovimientos || []);

        const movimientosNacionales = movimientosCrudos.map(m => ({
            ...m,
            tramo: m.tramo || 'nacional'
        }));

        // Preservar cualquier evento previo de Tramo Internacional (tanto en tracking_publico como en pedido)
        const rawIntlPedido = pedido?.eventosInternacionales || pedido?.tramoInternacionalEventos;
        let eventosInternacionales = Array.isArray(rawIntlPedido)
            ? rawIntlPedido.map(m => ({ ...m, tramo: 'internacional' }))
            : [];

        try {
            const respPrev = await fetch(url);
            if (respPrev.ok) {
                const docPrev = parseFirestoreDoc(await respPrev.json());
                const intlPrev = Array.isArray(docPrev?.historialMovimientos)
                    ? docPrev.historialMovimientos.filter(m => m && m.tramo === 'internacional')
                    : [];
                if (intlPrev.length > 0 && eventosInternacionales.length === 0) {
                    eventosInternacionales = intlPrev;
                }
            }
        } catch (ePrev) {}

        const vistosMov = new Set();
        const movimientos = [];
        [...movimientosNacionales, ...eventosInternacionales].forEach(ev => {
            const key = `${ev.tramo || 'nacional'}|${String(ev.fecha || '').toUpperCase()}|${String(ev.estatus || '').toUpperCase()}`;
            if (!vistosMov.has(key)) {
                vistosMov.add(key);
                movimientos.push(ev);
            }
        });

        const docPublico = {
            codigoGuia: String(codigoGuia).trim(),
            ordenId: pedido?.nro || pedido?.id || '',
            pedidoId: pedido?.id || '',
            courier: courierTipo,
            agencia: carrierNombre,
            cliente: clienteSanitizado,
            paisOrigenInternacional: pedido?.paisOrigenInternacional || '',
            estadoActual: estadoClave,
            estadoTexto: datosEstructurados?.resumen || normalizado?.resumen || normalizado?.detalle || 'En tránsito hacia destino',
            fechaEmision: pedido?.fecha || new Date().toLocaleDateString('es-VE'),
            fechaActualizacion: new Date().toISOString(),
            ciudadDestino: datosEstructurados?.ciudad || pedido?.rutasMotorizado || '',
            urlOficial: carrier ? construirUrlRastreo(carrier, codigoGuia) : '',
            historialMovimientos: movimientos
        };

        const fields = {};
        for (const [k, v] of Object.entries(docPublico)) {
            fields[k] = toFirestoreValue(v);
        }

        const resp = await fetch(url, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields })
        });

        if (!resp.ok) {
            console.warn(`[Tracking Público] Aviso actualizando tracking_publico/${codigoGuia}:`, resp.status);
            return false;
        }
        console.log(`✅ [Tracking Público] Sincronizado tracking_publico/${codigoGuia} (${estadoClave})`);
        return true;
    } catch (e) {
        console.warn(`[Tracking Público] Error sincronizando ${codigoGuia}:`, e.message);
        return false;
    }
}

// =========================================================================
// 2. MOTOR HÍBRIDO DE RASTREO CON TIMEOUT PROTEGIDO Y CIERRE SEGURO
// =========================================================================

function esperarConCancelacion(ms) {
    return new Promise(resolve => {
        _esperaTimeoutId = setTimeout(() => {
            _esperaTimeoutId = null;
            resolve();
        }, ms);
    });
}

/**
 * Consulta un portal de encomienda abriendo una pestaña en background
 */
async function consultarGuiaViaTab(carrier, numeroGuia) {
    if (_cancelarRastreo) return { exito: false, texto: '', error: 'Cancelado por usuario' };

    const url = construirUrlRastreo(carrier, numeroGuia);
    if (!url) return { exito: false, texto: '', error: 'URL inválida' };

    let tab = null;
    try {
        tab = await chrome.tabs.create({ url, active: false });
        _tabActivaId = tab.id;

        // Esperar a que la pestaña termine de cargar inicialmente con timeout máximo de 7 segundos
        await new Promise((resolve) => {
            const timeout = setTimeout(() => {
                chrome.tabs.onUpdated.removeListener(listener);
                resolve();
            }, 7000);

            function listener(tabId, info) {
                if (tabId === tab.id && info.status === 'complete') {
                    clearTimeout(timeout);
                    chrome.tabs.onUpdated.removeListener(listener);
                    resolve();
                }
            }
            chrome.tabs.onUpdated.addListener(listener);
        });

        if (_cancelarRastreo) return { exito: false, texto: '', error: 'Cancelado' };

        // 1. CASO ESPECIAL ZOOM: ZOOMTrack con interacción estricta y espera activa de resultado
        if (carrier.id === 'zoom') {
            const injection = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: async (numGuia) => {
                    // --- Script de Automatización ZOOMTrack en el DOM ---
                    // 1. Buscar input y asignar con setter nativo
                    const inputSelectors = [
                        "#form-field-nro_guia",
                        "input[name*='nro_guia' i]",
                        "input[name*='guia' i]",
                        "input[name*='codigo' i]",
                        "input[name*='tracking' i]",
                        "input[placeholder*='guia' i]",
                        "input[placeholder*='nro' i]",
                        "input[type='text']",
                        "input[type='search']"
                    ];

                    let input = null;
                    for (const sel of inputSelectors) {
                        const el = document.querySelector(sel);
                        if (el && el.offsetParent !== null) {
                            input = el;
                            break;
                        }
                    }
                    if (!input) {
                        input = document.querySelector("input[type='text'], input:not([type='hidden']):not([type='radio']):not([type='checkbox'])");
                    }

                    if (!input) {
                        return { exito: false, texto: '', error: 'Input de guía no encontrado en ZOOMTrack' };
                    }

                    input.focus();
                    try {
                        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                        if (nativeSetter) {
                            nativeSetter.call(input, numGuia);
                        } else {
                            input.value = numGuia;
                        }
                    } catch (e) {
                        input.value = numGuia;
                    }
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));

                    // 2. SELECCIÓN OBLIGATORIA DEL RADIO BUTTON 'ENVÍOS'
                    let radioEnvios = null;

                    // Buscar label con texto 'ENVÍOS', 'ENVIOS', 'ENVÍO', 'ENVIO'
                    const allLabels = Array.from(document.querySelectorAll('label, span, div, p'));
                    for (const lbl of allLabels) {
                        const txt = (lbl.innerText || lbl.textContent || '').trim().toUpperCase();
                        if (txt === 'ENVÍOS' || txt === 'ENVIOS' || txt === 'ENVÍO' || txt === 'ENVIO' || txt.includes('ENVÍO') || txt.includes('ENVIO')) {
                            const forId = lbl.getAttribute('for');
                            if (forId) {
                                const el = document.getElementById(forId);
                                if (el && el.type === 'radio') {
                                    radioEnvios = el;
                                    break;
                                }
                            }
                            const nested = lbl.querySelector("input[type='radio']");
                            if (nested) {
                                radioEnvios = nested;
                                break;
                            }
                            const prev = lbl.previousElementSibling;
                            if (prev && prev.type === 'radio') {
                                radioEnvios = prev;
                                break;
                            }
                            const next = lbl.nextElementSibling;
                            if (next && next.type === 'radio') {
                                radioEnvios = next;
                                break;
                            }
                        }
                    }

                    // Fallback a radio por value, id, name o primer radio
                    if (!radioEnvios) {
                        const radios = Array.from(document.querySelectorAll("input[type='radio']"));
                        for (const r of radios) {
                            const val = (r.value || '').toUpperCase();
                            const id = (r.id || '').toUpperCase();
                            const name = (r.name || '').toUpperCase();
                            if (val.includes('ENVIO') || id.includes('ENVIO') || val.includes('CARGA') || name.includes('TIPO')) {
                                radioEnvios = r;
                                break;
                            }
                        }
                        if (!radioEnvios && radios.length > 0) {
                            radioEnvios = radios[0];
                        }
                    }

                    if (radioEnvios) {
                        radioEnvios.checked = true;
                        try { radioEnvios.click(); } catch (e) {}
                        radioEnvios.dispatchEvent(new Event('change', { bubbles: true }));
                        radioEnvios.dispatchEvent(new Event('input', { bubbles: true }));
                    }

                    // Espera obligatoria de 300 ms antes de hacer clic en RASTREAR
                    await new Promise(r => setTimeout(r, 300));

                    // 3. Localizar y hacer clic en RASTREAR
                    let btnRastrear = null;
                    const candidates = Array.from(document.querySelectorAll("button, input[type='submit'], a.btn, .elementor-button, [role='button']"));
                    for (const b of candidates) {
                        const txt = (b.innerText || b.textContent || b.value || '').trim().toUpperCase();
                        if (txt.includes('RASTREAR') || txt.includes('CONSULTAR')) {
                            btnRastrear = b;
                            break;
                        }
                    }
                    if (!btnRastrear) {
                        btnRastrear = document.querySelector("#tracking-page-btn-rastrear, #home-btn-rastrear, button[type='submit'], input[type='submit']");
                    }

                    if (btnRastrear) {
                        btnRastrear.click();
                    } else {
                        const form = input.closest('form');
                        if (form && typeof form.requestSubmit === 'function') {
                            form.requestSubmit();
                        } else if (form) {
                            form.submit();
                        }
                    }

                    // 4. Espera Activa del Resultado (timeoutMs = 10000, verificación cada 500ms)
                    const keywords = [
                        'entregado', 'entregada', 'recibido', 'recibida', 'tránsito', 'transito',
                        'oficina', 'agencia', 'fecha', 'estatus', 'estado', 'destinatario',
                        'no existe', 'no encontrado', 'sin información', 'sin informacion',
                        'guía no encontrada', 'guia no encontrada', 'novedad', 'retenido',
                        'en ruta', 'disponible', 'taquilla', 'almacén', 'almacen', 'firma', 'receptor'
                    ];

                    const startTime = Date.now();
                    const timeoutMs = 10000;

                    while (Date.now() - startTime < timeoutMs) {
                        await new Promise(r => setTimeout(r, 500));

                        const containerSelectors = [
                            ".elementor-widget-container",
                            ".tracking-result",
                            "#resultado-rastreo",
                            ".tabla-rastreo",
                            "#tracking-status",
                            ".tracking-status",
                            ".resultado",
                            ".timeline",
                            "table",
                            "main",
                            "body"
                        ];

                        for (const sel of containerSelectors) {
                            const el = document.querySelector(sel);
                            if (el) {
                                const txt = (el.innerText || '').trim();
                                const txtLow = txt.toLowerCase();
                                const coincide = keywords.some(k => txtLow.includes(k));
                                if (coincide && txt.length > 40) {
                                    // Extraer historial de movimientos de Zoom
                                    const movs = [];
                                    try {
                                        const tables = Array.from(document.querySelectorAll('table'));
                                        let tZoom = null;
                                        for (const t of tables) {
                                            const tUpper = t.innerText.toUpperCase();
                                            if ((tUpper.includes('FECHA') || tUpper.includes('PASO') || tUpper.includes('HORA')) &&
                                                (tUpper.includes('ESTATUS') || tUpper.includes('DESCRIPCI') || tUpper.includes('EVENTO') || tUpper.includes('UBICACI'))) {
                                                tZoom = t;
                                                break;
                                            }
                                        }
                                        if (tZoom) {
                                            const rows = Array.from(tZoom.querySelectorAll('tr')).filter(r => r.querySelectorAll('td').length >= 3);
                                            rows.forEach((r, idx) => {
                                                const tds = Array.from(r.querySelectorAll('td')).map(td => td.innerText.trim());
                                                let fecha = '', hora = '', estatus = '', ubicacion = '', oficina = '';
                                                tds.forEach(val => {
                                                    if (/\d{2}[\/\-]\d{2}[\/\-]\d{4}/.test(val) && !fecha) fecha = val;
                                                    else if (/\d{1,2}:\d{2}/.test(val) && !hora) hora = val;
                                                    else if (/ENTREGAD|TRANSIT|TAQUILLA|OFICINA|RECIBID|RETIRAD|RUTA|REPARTO/i.test(val) && !estatus) estatus = val;
                                                    else if (/CARACAS|VALENCIA|MARACAY|BARQUISIMETO|MARACAIBO|PUERTO|SAN|LA /i.test(val) && !ubicacion) ubicacion = val;
                                                });
                                                if (!estatus && tds.length >= 3) estatus = tds[2];
                                                if (!ubicacion && tds.length >= 4) ubicacion = tds[3];
                                                if (!oficina && tds.length >= 5) oficina = tds[4];
                                                if (estatus || fecha) {
                                                    movs.push({
                                                        paso: idx + 1,
                                                        fecha: fecha || '',
                                                        hora: hora || '',
                                                        estatus: estatus || 'Movimiento registrado',
                                                        ubicacion: ubicacion || '',
                                                        oficina: oficina || ''
                                                    });
                                                }
                                            });
                                        }
                                    } catch (eM) {}

                                    return {
                                        exito: true,
                                        texto: txt,
                                        historialMovimientos: movs,
                                        url: window.location.href
                                    };
                                }
                            }
                        }
                    }

                    // Último intento en todo el documento
                    const bodyTxt = document.body ? (document.body.innerText || '').trim() : '';
                    const bodyLow = bodyTxt.toLowerCase();
                    if (keywords.some(k => bodyLow.includes(k)) && bodyTxt.length > 50) {
                        return {
                            exito: true,
                            texto: bodyTxt,
                            historialMovimientos: [],
                            url: window.location.href
                        };
                    }

                    // Si vence el tiempo y el contenedor sigue vacío:
                    return {
                        exito: false,
                        texto: '',
                        historialMovimientos: [],
                        error: 'Sin respuesta en ZOOMTrack'
                    };
                },
                args: [numeroGuia]
            });

            const resZoom = injection && injection[0] && injection[0].result;
            if (resZoom) {
                return {
                    exito: Boolean(resZoom.exito),
                    carrier: 'zoom',
                    texto: resZoom.texto || '',
                    datosZoom: {
                        historialMovimientos: resZoom.historialMovimientos || []
                    },
                    error: resZoom.error || '',
                    url: resZoom.url || url
                };
            }
            return { exito: false, texto: '', error: 'Sin respuesta en ZOOMTrack', url };
        }

        // 2. CASO ESPECIAL TEALCA: Interacción precisa y extracción estricta de la tabla ESTATUS GUÍA
        // REGLA CRÍTICA: Prohibido buscar "Entregado" en document.body.innerText global (la leyenda fija causa falsos positivos)
        if (carrier.id === 'tealca') {
            const injectionTealca = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: async (numGuia) => {
                    const inputSelectors = [
                        "#inputSearchTraking",
                        "input[name='numberTracking']",
                        "#busqueda",
                        "input#numero_guia",
                        "input[placeholder*='guia' i]",
                        "input[type='search']",
                        "input[type='text']"
                    ];

                    let input = null;
                    for (const sel of inputSelectors) {
                        const el = document.querySelector(sel);
                        if (el && el.offsetParent !== null) {
                            input = el;
                            break;
                        }
                    }
                    if (!input) input = document.querySelector("input[name='numberTracking'], input#inputSearchTraking");

                    if (input) {
                        input.focus();
                        try {
                            const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                            if (nativeSetter) {
                                nativeSetter.call(input, numGuia);
                            } else {
                                input.value = numGuia;
                            }
                        } catch (e) {
                            input.value = numGuia;
                        }
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                        input.dispatchEvent(new Event('change', { bubbles: true }));

                        await new Promise(r => setTimeout(r, 200));

                        let btn = document.getElementById('submitSearchTraking') ||
                                  document.querySelector("button[type='submit'], input[type='submit'], #btnRastrear");
                        if (btn) {
                            btn.click();
                        } else {
                            const form = input.closest('form');
                            if (form && typeof form.requestSubmit === 'function') form.requestSubmit();
                            else if (form) form.submit();
                        }
                    }

                    const startTime = Date.now();
                    const timeoutMs = 8500;
                    let contenedor = null;

                    while (Date.now() - startTime < timeoutMs) {
                        await new Promise(r => setTimeout(r, 500));
                        contenedor = document.getElementById('resultDataTraking') ||
                                     document.querySelector('.tracking-table, .tracking-table-responsive')?.parentElement;
                        if (contenedor) {
                            const filasD = contenedor.querySelectorAll('.tracking-table .tracking-row');
                            const filasM = contenedor.querySelectorAll('.tracking-table-responsive');
                            const errorEl = contenedor.querySelector('.tracking-error-message, .error-content');
                            if (filasD.length > 0 || filasM.length > 0 || (errorEl && errorEl.innerText.trim().length > 0)) {
                                break;
                            }
                        }
                    }

                    if (!contenedor) {
                        return { exito: false, texto: '', error: 'No cargó el contenedor de Tealca' };
                    }

                    const errorEl = contenedor.querySelector('.tracking-error-message, .error-content');
                    if (errorEl && errorEl.innerText.trim().length > 0) {
                        return {
                            exito: true,
                            noExiste: true,
                            texto: errorEl.innerText.trim(),
                            error: 'Guía no registrada o sin resultados en Tealca'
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

                            let colCodigo = '', colEstado = '', colCiudad = '', colZona = '', colEstatus = '';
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
                        return { exito: false, texto: '', error: 'Sin filas en la tabla de Tealca' };
                    }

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

                    let filaSel = filasExtraidas[filasExtraidas.length - 1];
                    if (numGuia) {
                        const m = filasExtraidas.find(f => (f.codigo || '').toLowerCase().includes(numGuia.toLowerCase()));
                        if (m) filaSel = m;
                    }

                    const estatusCol = (filaSel.estatus || '').trim().toUpperCase();

                    let estCodigo = 'en_transito';
                    let estEstandar = 'EN_TRANSITO';
                    let resTxt = `En tránsito (${filaSel.ciudad || 'Tealca'})`;

                    if (estatusCol.includes('TIENDA') || estatusCol.includes('ORIGEN') || estatusCol.includes('RECIBIDO')) {
                        estCodigo = 'en_origen';
                        estEstandar = 'EN_ORIGEN';
                        resTxt = `Recibido en agencia Tealca (${filaSel.zona || filaSel.ciudad || 'Origen'})`;
                    } else if (estatusCol.includes('TRÁNSITO') || estatusCol.includes('TRANSITO') || estatusCol.includes('CAMINO')) {
                        estCodigo = 'en_transito';
                        estEstandar = 'EN_TRANSITO';
                        resTxt = `En tránsito hacia destino (${filaSel.ciudad || 'En ruta'})`;
                    } else if (estatusCol.includes('OFICINA DESTINO') || estatusCol.includes('DISPONIBLE') || estatusCol.includes('TAQUILLA')) {
                        estCodigo = 'en_sucursal';
                        estEstandar = 'LISTO_RETIRO';
                        resTxt = `Disponible para retiro en taquilla/oficina destino (${filaSel.ciudad || filaSel.zona || 'Destino'})`;
                    } else if (estatusCol.includes('ENTREGADO') || estatusCol.includes('ENTREGADA')) {
                        estCodigo = 'entregado';
                        estEstandar = 'ENTREGADO';
                        resTxt = `Entregado al cliente (Confirmado por Tealca en ${filaSel.ciudad || 'Destino'})`;
                    }

                    let historialMovs = [];
                    if (eventosDetallados.length > 0) {
                        historialMovs = eventosDetallados;

                        // Validar cronológicamente el último evento detallado (corrige "En tránsito" cuando ya llegó a destino)
                        const parseTsT = (fStr) => {
                            if (!fStr) return null;
                            const m = String(fStr).match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
                            if (m) {
                                const p1 = parseInt(m[1], 10), p2 = parseInt(m[2], 10);
                                let y = parseInt(m[3], 10); if (y < 100) y += 2000;
                                let d = p1, mo = p2 - 1;
                                if (p2 > 12 && p1 <= 12) { d = p2; mo = p1 - 1; }
                                let hr = m[4] ? parseInt(m[4], 10) : 0;
                                const mn = m[5] ? parseInt(m[5], 10) : 0;
                                const ap = (m[7] || '').toUpperCase();
                                if (ap === 'PM' && hr < 12) hr += 12;
                                if (ap === 'AM' && hr === 12) hr = 0;
                                const dt = new Date(y, mo, d, hr, mn);
                                if (!isNaN(dt.getTime())) return dt.getTime();
                            }
                            return null;
                        };
                        let ultEv = eventosDetallados[eventosDetallados.length - 1];
                        if (eventosDetallados.length > 1) {
                            const ts0 = parseTsT(eventosDetallados[0].fecha);
                            const tsL = parseTsT(ultEv.fecha);
                            if (ts0 !== null && tsL !== null) {
                                ultEv = ts0 > tsL ? eventosDetallados[0] : ultEv;
                            } else if (/cread[oa]|tienda origen|recibido en origen/i.test(`${ultEv.estatus} ${ultEv.ubicacion}`) && !/cread[oa]|tienda origen/i.test(`${eventosDetallados[0].estatus}`)) {
                                ultEv = eventosDetallados[0];
                            }
                        }
                        const descUlt = [ultEv.estatus, ultEv.ubicacion, ultEv.oficina].filter(Boolean).join(' — ').trim();
                        const normUlt = descUlt.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

                        if (estCodigo !== 'entregado') {
                            if (/entregad[oa]|retirad[oa]\s+por\s+(el\s+)?(cliente|destinatario)|entrega\s+efectiva|entrega\s+efectuada|recibido\s+conforme/.test(normUlt)) {
                                estCodigo = 'entregado';
                                estEstandar = 'ENTREGADO';
                                if (descUlt) resTxt = descUlt;
                            } else if (/tienda\s+destino|recepcion\s+en\s+tienda|oficina\s+destino|sucursal\s+destino|disponible\s+para\s+(el\s+)?retiro|listo\s+para\s+(el\s+)?retiro|en\s+taquilla|en\s+sucursal|por\s+retirar/.test(normUlt)) {
                                estCodigo = 'en_sucursal';
                                estEstandar = 'LISTO_RETIRO';
                                if (descUlt) resTxt = descUlt;
                            }
                        }
                    } else {
                        filasExtraidas.forEach((f, idx) => {
                            historialMovs.push({
                                paso: idx + 1,
                                fecha: new Date().toLocaleDateString('es-VE'),
                                hora: '',
                                estatus: f.estatus || 'Actualización de Estatus',
                                ubicacion: [f.ciudad, f.estado].filter(Boolean).join(', ') || 'Sede Tealca',
                                oficina: f.zona || ''
                            });
                        });
                    }

                    return {
                        exito: true,
                        carrier: 'tealca',
                        datosTealca: {
                            estado: estCodigo,
                            estadoEstandar: estEstandar,
                            resumen: resTxt,
                            ciudad: filaSel.ciudad,
                            zona: filaSel.zona,
                            filas: filasExtraidas,
                            historialMovimientos: historialMovs
                        },
                        texto: resTxt,
                        url: window.location.href
                    };
                },
                args: [numeroGuia]
            });

            const resT = injectionTealca && injectionTealca[0] && injectionTealca[0].result;
            if (resT) {
                return {
                    exito: Boolean(resT.exito),
                    carrier: 'tealca',
                    datosTealca: resT.datosTealca || null,
                    texto: resT.texto || '',
                    error: resT.error || '',
                    url: resT.url || url
                };
            }
            return { exito: false, texto: '', error: 'Sin respuesta en Tealca', url };
        }

        // 3. CASO GENÉRICO PARA OTRAS AGENCIAS
        if (carrier.inputSelector && carrier.submitSelector) {
            try {
                await chrome.scripting.executeScript({
                    target: { tabId: tab.id },
                    func: (inSel, subSel, num) => {
                        const input = document.querySelector(inSel);
                        if (input) {
                            try {
                                const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                                if (nativeSetter) {
                                    nativeSetter.call(input, num);
                                } else {
                                    input.value = num;
                                }
                            } catch (e) {
                                input.value = num;
                            }
                            input.dispatchEvent(new Event('input', { bubbles: true }));
                            input.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                        const btn = document.querySelector(subSel);
                        if (btn) btn.click();
                    },
                    args: [carrier.inputSelector, carrier.submitSelector, numeroGuia]
                });
            } catch (errForm) {
                // Si la inyección falló, continuar
            }
        }

        // Breve espera para renderizado
        await esperarConCancelacion(carrier.waitMs || 2200);

        if (_cancelarRastreo) return { exito: false, texto: '', error: 'Cancelado' };

        // Inyectar script para extraer el texto renderizado
        const injection = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: (selector) => {
                try {
                    const el = selector ? document.querySelector(selector) : document.body;
                    return el ? el.innerText : (document.body ? document.body.innerText : '');
                } catch (e) {
                    return document.body ? document.body.innerText : '';
                }
            },
            args: [carrier.resultSelector || 'body']
        });

        const texto = (injection && injection[0] && injection[0].result) ? injection[0].result : '';
        return { exito: true, texto, url };
    } catch (e) {
        console.warn(`Aviso consultando pestaña para guía ${numeroGuia}:`, e.message);
        return { exito: false, texto: '', error: e.message, url };
    } finally {
        if (tab && tab.id) {
            try {
                await chrome.tabs.remove(tab.id);
            } catch (err) {}
        }
        if (_tabActivaId === tab?.id) {
            _tabActivaId = null;
        }
    }
}

/**
 * Evalúa el estado real desde el último evento cronológico de historialMovimientos (para Zoom/Tealca en Service Worker)
 */
function evaluarEstadoDesdeUltimoEventoSW(movimientos) {
    if (!Array.isArray(movimientos) || movimientos.length === 0) return null;
    const parseTs = (fStr, hStr) => {
        const s = `${fStr || ''} ${hStr || ''}`.trim();
        if (!s) return null;
        const m = s.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
        if (m) {
            const p1 = parseInt(m[1], 10), p2 = parseInt(m[2], 10);
            let y = parseInt(m[3], 10); if (y < 100) y += 2000;
            let d = p1, mo = p2 - 1;
            if (p2 > 12 && p1 <= 12) { d = p2; mo = p1 - 1; }
            let hr = m[4] ? parseInt(m[4], 10) : 0;
            const mn = m[5] ? parseInt(m[5], 10) : 0;
            const ap = (m[7] || '').toUpperCase();
            if (ap === 'PM' && hr < 12) hr += 12;
            if (ap === 'AM' && hr === 12) hr = 0;
            const dt = new Date(y, mo, d, hr, mn);
            if (!isNaN(dt.getTime())) return dt.getTime();
        }
        return null;
    };

    let ult = movimientos[movimientos.length - 1];
    if (movimientos.length > 1) {
        const ts0 = parseTs(movimientos[0].fecha, movimientos[0].hora);
        const tsL = parseTs(ult.fecha, ult.hora);
        if (ts0 !== null && tsL !== null) {
            ult = ts0 > tsL ? movimientos[0] : ult;
        } else if (/cread[oa]|tienda origen|recibido en origen/i.test(`${ult.estatus} ${ult.ubicacion}`) && !/cread[oa]|tienda origen/i.test(`${movimientos[0].estatus}`)) {
            ult = movimientos[0];
        }
    }

    const desc = [ult.estatus, ult.ubicacion, ult.oficina].filter(Boolean).join(' — ').trim();
    const norm = desc.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (/entregad[oa]|retirad[oa]\s+por\s+(el\s+)?(cliente|destinatario)|entrega\s+efectiva|entrega\s+efectuada|recibido\s+conforme/.test(norm)) {
        return { estado: ESTADOS_ESTANDAR.ENTREGADO, resumen: desc };
    }
    if (/tienda\s+destino|recepcion\s+en\s+tienda|oficina\s+destino|sucursal\s+destino|disponible\s+para\s+(el\s+)?retiro|listo\s+para\s+(el\s+)?retiro|en\s+taquilla|en\s+sucursal|por\s+retirar/.test(norm)) {
        return { estado: ESTADOS_ESTANDAR.LISTO_RETIRO, resumen: desc };
    }
    return null;
}

/**
 * Parsea el HTML de ZOOMTrack directamente en el Service Worker (sin DOMParser)
 * filtrando scripts, headers, navs y localizando el bloque "INFORMACIÓN DEL ENVÍO".
 */
function parsearHtmlTrackingZoom(htmlRaw) {
    if (!htmlRaw || typeof htmlRaw !== 'string') {
        return {
            estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
            resumen: 'Sin respuesta HTML de ZOOMTrack',
            bloqueoTemporal: false
        };
    }

    // 1. Limpieza RIGUROSA inicial: eliminar scripts, estilos, noscript, headers y navs
    // Esto previene falsos positivos porque Zoom incluye ct-bot-detector en sus scripts
    let limpio = htmlRaw
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
        .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
        .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ')
        .replace(/<header\b[^<]*(?:(?!<\/header>)<[^<]*)*<\/header>/gi, ' ')
        .replace(/<nav\b[^<]*(?:(?!<\/nav>)<[^<]*)*<\/nav>/gi, ' ')
        .replace(/<footer\b[^<]*(?:(?!<\/footer>)<[^<]*)*<\/footer>/gi, ' ');

    // 2. Normalizar etiquetas y espacios
    limpio = limpio
        .replace(/<br\s*[\/]?>/gi, '\n')
        .replace(/<\/p>|<\/div>|<\/tr>|<\/li>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&[a-z]+;/gi, ' ')
        .replace(/[ \t]+/g, ' ')
        .trim();

    // 3. VERIFICAR PRIMERO SI CONTIENE "INFORMACIÓN DEL ENVÍO"
    const regexEncabezado = /informaci[oó]n\s+del\s+env[ií]o/i;
    const matchEncabezado = limpio.search(regexEncabezado);

    // Extraer historial de movimientos desde el HTML crudo
    const historialMovimientos = [];
    try {
        const trMatches = htmlRaw.match(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi) || [];
        let pCount = 1;
        trMatches.forEach(tr => {
            const tdMatches = tr.match(/<td\b[^>]*>([\s\S]*?)<\/td>/gi) || [];
            if (tdMatches.length >= 3) {
                const celdas = tdMatches.map(td => td.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
                let f = '', h = '', e = '', u = '', o = '';
                celdas.forEach(val => {
                    if (/\d{2}[\/\-]\d{2}[\/\-]\d{4}/.test(val) && !f) f = val;
                    else if (/\d{1,2}:\d{2}/.test(val) && !h) h = val;
                    else if (/ENTREGAD|TRANSIT|TAQUILLA|OFICINA|RECIBID|RETIRAD|RUTA|REPARTO/i.test(val) && !e) e = val;
                    else if (/CARACAS|VALENCIA|MARACAY|BARQUISIMETO|MARACAIBO|PUERTO|SAN|LA /i.test(val) && !u) u = val;
                });
                if (!e && celdas.length >= 3) e = celdas[2];
                if (!u && celdas.length >= 4) u = celdas[3];
                if (!o && celdas.length >= 5) o = celdas[4];
                if (e || f) {
                    historialMovimientos.push({
                        paso: pCount++,
                        fecha: f,
                        hora: h,
                        estatus: e,
                        ubicacion: u,
                        oficina: o
                    });
                }
            }
        });
    } catch (eM) {}

    if (matchEncabezado !== -1) {
        // ¡Éxito! Contiene la información del envío. Se ignora cualquier mención a CleanTalk
        const seccionTracking = limpio.substring(matchEncabezado);

        // Validación de seguridad por último evento cronológico de Zoom antes de clasificar en tránsito
        const overrideZoomSW = evaluarEstadoDesdeUltimoEventoSW(historialMovimientos);
        if (overrideZoomSW && overrideZoomSW.estado === ESTADOS_ESTANDAR.ENTREGADO) {
            return {
                estado: ESTADOS_ESTANDAR.ENTREGADO,
                resumen: overrideZoomSW.resumen || 'Entregado al cliente (Confirmado por Zoom)',
                historialMovimientos,
                bloqueoTemporal: false
            };
        }

        // A) PRIORIDAD 1: ENTREGADO (Evaluar SIEMPRE antes que taquilla/oficina)
        if (/\b(entregad[oa]\s+al\s+cliente|retirad[oa]\s+por\s+destinatario|entregad[oa]s?|recibid[oa]s?\s+conforme|entregad[oa]\s+en\s+destino|entrega\s+efectuada|retirad[oa]\s+por|delivered|signed\s+by)\b/i.test(seccionTracking)) {
            const matchRecibido = seccionTracking.match(/recibid[oa]\s+por\s*:?\s*([A-Za-z\s]+)/i);
            const detalle = matchRecibido 
                ? `Entregado (Recibió: ${matchRecibido[1].trim().substring(0, 30)})` 
                : 'Entregado al cliente (Confirmado por Zoom)';
            return {
                estado: ESTADOS_ESTANDAR.ENTREGADO,
                resumen: detalle,
                historialMovimientos,
                bloqueoTemporal: false
            };
        }

        // B) PRIORIDAD 2: NOVEDAD (Devuelto, Retenido, Dirección Incorrecta)
        if (/\b(devuelt[oa]s?|devoluci[oó]n|retenid[oa]s?|direcci[oó]n\s+incorrecta|siniestro|extrav[ií]o|exception|aver[ií]a|da[ñn]ad[oa]|on\s+hold)\b/i.test(seccionTracking)) {
            return {
                estado: ESTADOS_ESTANDAR.NOVEDAD,
                resumen: 'Novedad o retención detectada en Zoom',
                historialMovimientos,
                bloqueoTemporal: false
            };
        }

        // C) PRIORIDAD 3: LISTO_RETIRO (Solo si NO está entregado ni tiene novedad)
        if (overrideZoomSW && overrideZoomSW.estado === ESTADOS_ESTANDAR.LISTO_RETIRO) {
            return {
                estado: ESTADOS_ESTANDAR.LISTO_RETIRO,
                resumen: overrideZoomSW.resumen || 'Disponible para retiro en oficina/taquilla destino Zoom',
                historialMovimientos,
                bloqueoTemporal: false
            };
        }
        if (/\b(disponible\s+para\s+(el\s+)?retiro|en\s+taquilla|en\s+oficina\s+destino|en\s+ciudad\s+destino|en\s+oficina|en\s+agencia\s+destino|ready\s+for\s+pick-?up)\b/i.test(seccionTracking)) {
            return {
                estado: ESTADOS_ESTANDAR.LISTO_RETIRO,
                resumen: 'Disponible para retiro en oficina/taquilla destino Zoom',
                historialMovimientos,
                bloqueoTemporal: false
            };
        }

        // D) PRIORIDAD 4: EN_TRANSITO (En camino, en tránsito, despachado)
        if (/\b(en\s+camino|en\s+tr[aá]nsito|despachad[oa]|in\s+transit|en\s+ruta|en\s+viaje|recibid[oa]\s+en\s+origen)\b/i.test(seccionTracking)) {
            return {
                estado: ESTADOS_ESTANDAR.EN_TRANSITO,
                resumen: 'En tránsito hacia destino (Zoom)',
                historialMovimientos,
                bloqueoTemporal: false
            };
        }

        // D) Fallback si hay texto en la sección
        const lineas = seccionTracking.split('\n').map(l => l.trim()).filter(l => l.length > 5);
        const resumenFallback = lineas.slice(0, 2).join(' • ');

        return {
            estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
            resumen: resumenFallback.substring(0, 90) || 'Estatus recibido en Zoom',
            historialMovimientos,
            bloqueoTemporal: false
        };
    }

    // 4. ÚNICAMENTE SI NO APARECE "INFORMACIÓN DEL ENVÍO", verificar si es bloqueo real de CleanTalk
    if (/sent\s+forms\s+too\s+often|forbidden|access\s+denied|bloqueo\s+temporal/i.test(limpio)) {
        return {
            estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
            resumen: 'Bloqueo temporal anti-spam detectado en Zoom (CleanTalk: Sent forms too often)',
            bloqueoTemporal: true,
            requiereCaptcha: true
        };
    }

    // 5. Verificar si dice explícitamente no encontrada o sin información
    if (/no\s+encontrad[oa]|no\s+existe|sin\s+informaci[oó]n|gu[ií]a\s+inv[aá]lida/i.test(limpio)) {
        return {
            estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
            resumen: 'Guía no registrada o no encontrada en Zoom',
            bloqueoTemporal: false
        };
    }

    return {
        estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
        resumen: 'No se encontró el bloque "INFORMACIÓN DEL ENVÍO" en la respuesta',
        bloqueoTemporal: false
    };
}

/**
 * Consulta vía fetch directo si la agencia devuelve HTML estático
 */
async function consultarGuiaViaFetch(carrier, numeroGuia) {
    if (_cancelarRastreo) return { exito: false, texto: '', error: 'Cancelado' };
    const url = construirUrlRastreo(carrier, numeroGuia);
    if (!url) return { exito: false, texto: '', error: 'URL inválida' };

    const controller = new AbortController();
    _activeAbortController = controller;
    const timeoutId = setTimeout(() => controller.abort(), 9000);

    try {
        const resp = await fetch(url, {
            method: 'GET',
            credentials: 'omit',
            headers: {
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
            },
            signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (!resp.ok) {
            const isBlocked = (resp.status === 403 || resp.status === 429);
            return {
                exito: false,
                texto: '',
                error: isBlocked ? `Bloqueo HTTP ${resp.status} (CleanTalk/Forbidden)` : `HTTP ${resp.status}`,
                bloqueoTemporal: isBlocked,
                requiereCaptcha: isBlocked,
                url
            };
        }

        const html = await resp.text();

        // Si es Zoom, usar parser especializado para Service Worker (sin DOMParser)
        if (carrier.id === 'zoom') {
            const parsed = parsearHtmlTrackingZoom(html);
            return {
                exito: true,
                parsed,
                texto: html,
                bloqueoTemporal: Boolean(parsed.bloqueoTemporal),
                requiereCaptcha: Boolean(parsed.requiereCaptcha),
                url
            };
        }

        const texto = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        return { exito: true, texto, url };
    } catch (e) {
        clearTimeout(timeoutId);
        const errorMsg = e.name === 'AbortError' ? 'Tiempo de espera agotado (Timeout 9s)' : e.message;
        return { exito: false, texto: '', error: errorMsg, url };
    } finally {
        if (_activeAbortController === controller) {
            _activeAbortController = null;
        }
    }
}

/**
 * Disparador unificado de consulta por guía
 */
async function consultarGuiaPublica(carrier, numeroGuia) {
    if (carrier.modo === 'fetch') {
        return await consultarGuiaViaFetch(carrier, numeroGuia);
    }
    return await consultarGuiaViaTab(carrier, numeroGuia);
}

// =========================================================================
// 3. SECUENCIADOR Y REGLA MULTI-GUÍA CON PROTECCIÓN TOTAL DE ESTADO
// =========================================================================

export async function ejecutarRastreoSecuencial(forzar = false) {
    const ahora = Date.now();
    // Si ya hay un rastreo pero lleva más de 45 segundos o el usuario lo fuerza, recuperarse
    if (_rastreoEnProgreso && !forzar && (ahora - _ultimoInicioRastreoTimestamp < 45000)) {
        console.warn("Ya hay un ciclo de rastreo en progreso activo.");
        return;
    }

    // Si se fuerza o venció el tiempo de un proceso anterior colgado, limpiar estado previo
    if (_rastreoEnProgreso) {
        _cancelarRastreo = true;
        if (_activeAbortController) {
            try { _activeAbortController.abort(); } catch (e) {}
            _activeAbortController = null;
        }
        if (_tabActivaId) {
            chrome.tabs.remove(_tabActivaId).catch(() => {});
            _tabActivaId = null;
        }
        await new Promise(r => setTimeout(r, 200));
    }

    _ultimoInicioRastreoTimestamp = Date.now();
    _rastreoEnProgreso = true;
    _cancelarRastreo = false;

    await chrome.storage.local.set({ enProgreso: true });
    enviarMensajePopup({
        tipo: 'INICIO_RASTREO',
        mensaje: 'Conectando con Firebase...'
    });

    try {
        const pedidos = await obtenerPedidosPendientesFirestore();
        console.log(`📦 Encontrados ${pedidos.length} pedidos pendientes en Firebase.`);

        if (_cancelarRastreo) return;

        // Desglosar la lista de guías a verificar (Filtro Estricto: excluir cerrados, MOTJ/MOT y motorizados)
        const listaTareas = [];
        for (const ped of pedidos) {
            const estadoGlobal = (ped.estado || '').toLowerCase().trim();
            if (['entregado', 'anulado', 'cancelado', 'devuelto'].includes(estadoGlobal)) {
                continue;
            }

            let guias = Array.isArray(ped.guiasEnvio) && ped.guiasEnvio.length > 0 ? ped.guiasEnvio : [];
            // Leer ÚNICAMENTE tracking o ultimaGuiaAsignada de encomienda. NUNCA trackingMotorizado.
            const rawTrack = ped.tracking || ped.ultimaGuiaAsignada;
            if (rawTrack && guias.length === 0) {
                const trackings = rawTrack.split(/[,;/]+/).map(s => s.trim()).filter(Boolean);
                guias = trackings.map(num => ({
                    numero: num,
                    agencia: ped.agenciaEnvio || ped.envio || 'Tealca',
                    estadoRastreo: 'EN_TRANSITO',
                    destinatario: ped.cliente || '',
                    tipoTramo: 'ENTREGA_CLIENTE'
                }));
            }
            ped.guiasEnvio = guias;

            ped.guiasEnvio.forEach((g, idx) => {
                const estatus = (g.estadoRastreo || '').toUpperCase().trim();
                const agenciaTexto = g.agencia || ped.agenciaEnvio || ped.envio || '';

                // Filtro estricto: descartar guías ya entregadas, códigos MOTJ/MOT y métodos de motorizado
                if (estatus !== ESTADOS_ESTANDAR.ENTREGADO && esGuiaValidaParaRastreo(g.numero, agenciaTexto)) {
                    listaTareas.push({
                        pedido: ped,
                        guia: g,
                        guiaIndex: idx,
                        totalGuiasPedido: ped.guiasEnvio.length
                    });
                }
            });
        }

        const totalTareas = listaTareas.length;
        if (totalTareas === 0) {
            enviarMensajePopup({
                tipo: 'FIN_RASTREO',
                procesadas: 0,
                total: 0,
                mensaje: 'No hay guías pendientes por revisar en este momento.'
            });
            return;
        }

        let procesadas = 0;
        let entregadasNuevas = 0;
        let novedadesDetectadas = 0;
        let captchasRequeridos = 0;
        let _zoomBloqueadoTemporal = false;

        const historialResultados = [];

        enviarMensajePopup({
            tipo: 'PROGRESO_RASTREO',
            procesadas: 0,
            total: totalTareas,
            mensaje: `Iniciando revisión de ${totalTareas} guías...`
        });

        for (let i = 0; i < listaTareas.length; i++) {
            if (_cancelarRastreo) {
                console.log("Rastreo interrumpido por el usuario.");
                break;
            }

            const tarea = listaTareas[i];
            const numGuia = tarea.guia.numero;
            const rawAgencia = (tarea.guia.agencia || tarea.pedido.agenciaEnvio || tarea.pedido.envio || '').trim();
            const carrier = detectarCarrier(rawAgencia);

            // Si es entrega local / motorizado / delivery directo sin portal público
            if (!carrier) {
                const nombreAgencia = rawAgencia || 'Motorizado / Entrega Local';
                if (!tarea.guia.tipoTramo) {
                    tarea.guia.tipoTramo = 'ENTREGA_CLIENTE';
                }

                // Si no tiene estatus asignado, mantenerlo como EN_TRANSITO
                const estatusLocal = tarea.guia.estadoRastreo || ESTADOS_ESTANDAR.EN_TRANSITO;
                const resumenLocal = `Envío local / motorizado (${nombreAgencia}). Requiere confirmación manual.`;

                tarea.guia.estadoRastreo = estatusLocal;
                tarea.guia.ultimaRevision = new Date().toISOString();
                tarea.guia.ultimoDetalleRastreo = resumenLocal;
                tarea.guia.requiereCaptcha = false;
                tarea.guia.urlRastreo = '';

                const itemHistorial = {
                    numero: numGuia || 'S/N',
                    agencia: nombreAgencia,
                    tipoTramo: 'ENTREGA_CLIENTE',
                    cliente: tarea.pedido.cliente || 'Cliente',
                    pedidoId: tarea.pedido.id,
                    estadoRastreo: estatusLocal,
                    resumen: resumenLocal,
                    requiereCaptcha: false,
                    urlRastreo: '',
                    fecha: new Date().toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' })
                };
                historialResultados.push(itemHistorial);
                procesadas++;

                enviarMensajePopup({
                    tipo: 'PROGRESO_RASTREO',
                    procesadas,
                    total: totalTareas,
                    guiaActual: numGuia || 'S/N',
                    agenciaActual: nombreAgencia,
                    clienteActual: tarea.pedido.cliente,
                    mensaje: `Guía local ${numGuia || 'S/N'} (${nombreAgencia}) registrada.`
                });

                continue;
            }

            const nombreCarrier = carrier.nombre || rawAgencia || 'Encomienda';
            if (!tarea.guia.tipoTramo) {
                tarea.guia.tipoTramo = carrier.categoria === 'INTERNACIONAL' ? 'IMPORTACION' : 'ENTREGA_CLIENTE';
            }

            enviarMensajePopup({
                tipo: 'PROGRESO_RASTREO',
                procesadas: i + 1,
                total: totalTareas,
                guiaActual: numGuia,
                agenciaActual: nombreCarrier,
                clienteActual: tarea.pedido.cliente,
                mensaje: `Consultando guía ${numGuia} (${nombreCarrier})...`
            });

            // 1. Ejecutar consulta al portal público (respetando bloqueo temporal anti-spam)
            let normalizado;
            let resultadoPortal = null;

            if (carrier.id === 'zoom' && _zoomBloqueadoTemporal) {
                normalizado = {
                    estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
                    resumen: 'Pausado: Bloqueo anti-spam activo en Zoom (CleanTalk)',
                    requiereCaptcha: true,
                    confianza: 'alta'
                };
                resultadoPortal = { exito: false, url: construirUrlRastreo(carrier, numGuia) };
            } else {
                resultadoPortal = await consultarGuiaPublica(carrier, numGuia);

                if (_cancelarRastreo) break;

                // 2. Normalizar el estatus
                if (resultadoPortal && resultadoPortal.datosTealca) {
                    normalizado = {
                        estado: resultadoPortal.datosTealca.estadoEstandar || 'EN_TRANSITO',
                        resumen: resultadoPortal.datosTealca.resumen || 'En tránsito (Tealca)',
                        detalle: resultadoPortal.datosTealca.resumen || 'En tránsito (Tealca)',
                        requiereCaptcha: false,
                        confianza: 'alta'
                    };
                    tarea.guia.historialMovimientos = resultadoPortal.datosTealca.historialMovimientos || [];
                    tarea.guia.estadoCodigo = resultadoPortal.datosTealca.estado;
                } else if (resultadoPortal && resultadoPortal.parsed) {
                    normalizado = resultadoPortal.parsed;
                    if (resultadoPortal.parsed.historialMovimientos) {
                        tarea.guia.historialMovimientos = resultadoPortal.parsed.historialMovimientos;
                    }
                    if (resultadoPortal.bloqueoTemporal) {
                        _zoomBloqueadoTemporal = true;
                    }
                } else if (resultadoPortal && resultadoPortal.datosZoom) {
                    normalizado = normalizarEstatus(resultadoPortal.texto);
                    const movsZ = resultadoPortal.datosZoom.historialMovimientos || [];
                    tarea.guia.historialMovimientos = movsZ;
                    const overrideZ = evaluarEstadoDesdeUltimoEventoSW(movsZ);
                    if (overrideZ) {
                        if (overrideZ.estado === ESTADOS_ESTANDAR.ENTREGADO) {
                            normalizado.estado = ESTADOS_ESTANDAR.ENTREGADO;
                            if (overrideZ.resumen) normalizado.resumen = overrideZ.resumen;
                        } else if (overrideZ.estado === ESTADOS_ESTANDAR.LISTO_RETIRO && normalizado.estado !== ESTADOS_ESTANDAR.ENTREGADO) {
                            normalizado.estado = ESTADOS_ESTANDAR.LISTO_RETIRO;
                            if (overrideZ.resumen) normalizado.resumen = overrideZ.resumen;
                        }
                    }
                } else if (resultadoPortal && resultadoPortal.exito) {
                    normalizado = normalizarEstatus(resultadoPortal.texto);
                } else {
                    normalizado = {
                        estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
                        resumen: resultadoPortal?.error || 'Verificar en portal (Sin respuesta)',
                        requiereCaptcha: Boolean(resultadoPortal?.requiereCaptcha || resultadoPortal?.bloqueoTemporal),
                        confianza: 'baja'
                    };
                    if (resultadoPortal?.bloqueoTemporal && carrier.id === 'zoom') {
                        _zoomBloqueadoTemporal = true;
                    }
                }
            }

            // Actualizar objeto de guía en memoria
            tarea.guia.estadoRastreo = normalizado.estado;
            tarea.guia.ultimaRevision = new Date().toISOString();
            tarea.guia.ultimoDetalleRastreo = normalizado.resumen;
            tarea.guia.requiereCaptcha = normalizado.requiereCaptcha;
            tarea.guia.urlRastreo = resultadoPortal?.url || (carrier ? construirUrlRastreo(carrier, numGuia) : '');

            // Contadores y marca de entregado
            if (normalizado.estado === ESTADOS_ESTANDAR.ENTREGADO) {
                tarea.guia.entregado = true;
                entregadasNuevas++;
            }
            if (normalizado.estado === ESTADOS_ESTANDAR.NOVEDAD) novedadesDetectadas++;
            if (normalizado.requiereCaptcha) captchasRequeridos++;

            const itemHistorial = {
                numero: numGuia,
                agencia: nombreCarrier,
                tipoTramo: tarea.guia.tipoTramo || (carrier?.categoria === 'INTERNACIONAL' ? 'IMPORTACION' : 'ENTREGA_CLIENTE'),
                cliente: tarea.pedido.cliente || 'Cliente',
                pedidoId: tarea.pedido.id,
                estadoRastreo: normalizado.estado,
                resumen: normalizado.resumen,
                requiereCaptcha: normalizado.requiereCaptcha,
                urlRastreo: tarea.guia.urlRastreo,
                fecha: new Date().toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' })
            };
            historialResultados.push(itemHistorial);

            // Registrar cada revisión inmediatamente con deduplicación estricta y notificar al popup
            await guardarEnHistorial(itemHistorial);

            // 3. Regla de Cierre Diferenciada (Importación / Amazon vs Entrega al Cliente)
            const todasGuias = tarea.pedido.guiasEnvio || [tarea.guia];
            const camposActualizar = {
                guiasEnvio: todasGuias,
                ultimaRevisionRastreo: new Date().toISOString()
            };
            const fieldPaths = ['guiasEnvio', 'ultimaRevisionRastreo'];

            const estadoActualPedido = (tarea.pedido.estado || '').toLowerCase();

            // Si la guía es de importación y fue entregada
            if (tarea.guia.tipoTramo === 'IMPORTACION' && normalizado.estado === ESTADOS_ESTANDAR.ENTREGADO) {
                tarea.guia.recibidaImportacion = true;
            }

            // Separar guías por tramo
            const guiasImportacion = todasGuias.filter(g => g.tipoTramo === 'IMPORTACION');
            const guiasEntregaCliente = todasGuias.filter(g => g.tipoTramo !== 'IMPORTACION');

            // Regla A: Si tiene guías de Importación y todas las de importación fueron entregadas:
            // Pasa a "En Casillero / Listo para Despacho" (NUNCA a "Entregado" al cliente)
            if (guiasImportacion.length > 0) {
                const todasImportacionesEntregadas = guiasImportacion.every(g => (g.estadoRastreo || '').toUpperCase() === ESTADOS_ESTANDAR.ENTREGADO);
                if (todasImportacionesEntregadas && !['en casillero / listo para despacho', 'despachado', 'entregado'].includes(estadoActualPedido)) {
                    camposActualizar.estado = 'En Casillero / Listo para Despacho';
                    fieldPaths.push('estado');

                    try {
                        chrome.notifications.create({
                            type: 'basic',
                            iconUrl: 'icons/icon-128.png',
                            title: '📦 ¡Llegó repuesto de Amazon! (UPS/DHL)',
                            message: `El pedido #${tarea.pedido.id} (${tarea.pedido.cliente || 'Cliente'}) ya fue recibido en casillero y está listo para despacho.`,
                            priority: 2
                        });
                    } catch (eNotif) {}
                }
            }

            // Regla B: Solo marcar como 'Entregado' si el 100% de las guías de ENTREGA AL CLIENTE están entregadas
            // (Si solo tiene guías de importación y ninguna de entrega cliente, NUNCA se marca 'Entregado')
            if (guiasEntregaCliente.length > 0) {
                const todasClienteEntregadas = guiasEntregaCliente.every(g => g.entregado === true || (g.estadoRastreo || '').toUpperCase() === ESTADOS_ESTANDAR.ENTREGADO);
                if (todasClienteEntregadas && estadoActualPedido !== 'entregado') {
                    camposActualizar.estado = 'Entregado';
                    camposActualizar.fechaEntrega = new Date().toLocaleDateString('es-VE');
                    fieldPaths.push('estado', 'fechaEntrega');

                    try {
                        chrome.notifications.create({
                            type: 'basic',
                            iconUrl: 'icons/icon-128.png',
                            title: '🎉 ¡Pedido Entregado! - Inversiones FB Parts',
                            message: `El pedido #${tarea.pedido.id} de ${tarea.pedido.cliente || 'Cliente'} (${todasGuias.length} bulto/s) ha sido confirmado como ENTREGADO en destino.`,
                            priority: 2
                        });
                    } catch (eNotif) {}
                }
            }

            // 4. Guardar en Firestore
            await actualizarPedidoFirestore(tarea.pedido.id, camposActualizar, fieldPaths);

            // Sincronizar espejo público sanitizado para clientes en tracking_publico/{codigoGuia}
            await sincronizarTrackingPublico({
                codigoGuia: numGuia,
                pedido: tarea.pedido,
                carrier,
                normalizado,
                datosEstructurados: resultadoPortal?.datosTealca || resultadoPortal?.datosZoom
            });

            procesadas++;

            // 5. PAUSA RESPETUOSA (2.5 segundos para Zoom y agencias fetch, 2.0s para otras)
            if (i < listaTareas.length - 1 && !_cancelarRastreo) {
                const pausaMs = (carrier?.id === 'zoom' || carrier?.modo === 'fetch') ? 2500 : 2000;
                await esperarConCancelacion(pausaMs);
            }
        }

        // Guardar estadísticas históricas
        const storageData = await chrome.storage.local.get(['estadisticasHistoricas']);
        const statsPrev = storageData.estadisticasHistoricas || { entregadas: 0, novedades: 0, verificadas: 0 };

        const nuevasStats = {
            entregadas: statsPrev.entregadas + entregadasNuevas,
            novedades: statsPrev.novedades + novedadesDetectadas,
            verificadas: statsPrev.verificadas + procesadas
        };

        await chrome.storage.local.set({
            ultimoRastreoTimestamp: new Date().toISOString(),
            estadisticasHistoricas: nuevasStats
        });

        enviarMensajePopup({
            tipo: 'FIN_RASTREO',
            procesadas,
            total: totalTareas,
            entregadasNuevas,
            novedadesDetectadas,
            captchasRequeridos
        });

        if (procesadas > 0 && !_cancelarRastreo) {
            try {
                chrome.notifications.create({
                    type: 'basic',
                    iconUrl: 'icons/icon-128.png',
                    title: '✅ Rastreo Finalizado - FB Parts',
                    message: `Se revisaron ${procesadas} guías: ${entregadasNuevas} entregadas, ${novedadesDetectadas} novedades, ${captchasRequeridos} requieren verificación.`,
                    priority: 1
                });
            } catch (eN) {}
        }

    } catch (errorGeneral) {
        console.error("Error general en ejecutarRastreoSecuencial:", errorGeneral);
        enviarMensajePopup({
            tipo: 'FIN_RASTREO',
            error: errorGeneral.message || 'Error general en el proceso'
        });
    } finally {
        // Garantizar que SIEMPRE se libere el estado de ejecución
        _rastreoEnProgreso = false;
        _cancelarRastreo = false;
        _tabActivaId = null;
        await chrome.storage.local.set({ enProgreso: false });
    }
}

function enviarMensajePopup(mensaje) {
    try {
        chrome.runtime.sendMessage(mensaje).catch(() => {});
    } catch (e) {}
}

// =========================================================================
// 4. PROGRAMACIÓN DE CHEQUEOS AUTOMÁTICOS CON CHROME.ALARMS
// =========================================================================

async function configurarAlarmasProgramadas(activo = true) {
    await chrome.alarms.clear('alarma_rastreo_9am');
    await chrome.alarms.clear('alarma_rastreo_3pm');

    if (!activo) {
        console.log("⏰ Alarmas de rastreo automático desactivadas.");
        await chrome.storage.local.set({ autoCheckActivo: false });
        return;
    }

    await chrome.storage.local.set({ autoCheckActivo: true });

    const ahora = new Date();

    function calcularProximoDisparo(horaObjetivo) {
        const d = new Date();
        d.setHours(horaObjetivo, 0, 0, 0);
        if (d <= ahora) {
            d.setDate(d.getDate() + 1);
        }
        return d.getTime();
    }

    const trigger9am = calcularProximoDisparo(9);
    const trigger3pm = calcularProximoDisparo(15);

    chrome.alarms.create('alarma_rastreo_9am', {
        when: trigger9am,
        periodInMinutes: 24 * 60
    });

    chrome.alarms.create('alarma_rastreo_3pm', {
        when: trigger3pm,
        periodInMinutes: 24 * 60
    });
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name.startsWith('alarma_rastreo')) {
        console.log(`⏰ Alarma ${alarm.name} disparada. Ejecutando rastreo automático...`);
        ejecutarRastreoSecuencial();
    }
});

// =========================================================================
// 5. RECEPCIÓN DE MENSAJES DESDE EL POPUP (CON RESET INMEDIATO)
// =========================================================================

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.tipo === 'INICIAR_RASTREO') {
        ejecutarRastreoSecuencial(Boolean(request.forzar));
        sendResponse({ ok: true, status: 'iniciado' });
        return true;
    }

    if (request.tipo === 'DETENER_RASTREO') {
        _cancelarRastreo = true;
        _rastreoEnProgreso = false;

        if (_activeAbortController) {
            try { _activeAbortController.abort(); } catch (e) {}
            _activeAbortController = null;
        }

        // Cerrar inmediatamente cualquier pestaña de background abierta
        if (_tabActivaId) {
            chrome.tabs.remove(_tabActivaId).catch(() => {});
            _tabActivaId = null;
        }
        if (_esperaTimeoutId) {
            clearTimeout(_esperaTimeoutId);
            _esperaTimeoutId = null;
        }

        chrome.storage.local.set({ enProgreso: false }).then(() => {
            enviarMensajePopup({ tipo: 'FIN_RASTREO', motivo: 'detenido_por_usuario' });
            sendResponse({ ok: true, detenido: true });
        }).catch(() => {
            sendResponse({ ok: true, detenido: true });
        });
        return true;
    }

    if (request.tipo === 'FORZAR_REINICIO_ESTADO') {
        _cancelarRastreo = true;
        _rastreoEnProgreso = false;
        if (_activeAbortController) {
            try { _activeAbortController.abort(); } catch (e) {}
            _activeAbortController = null;
        }
        if (_tabActivaId) {
            chrome.tabs.remove(_tabActivaId).catch(() => {});
            _tabActivaId = null;
        }
        if (_esperaTimeoutId) {
            clearTimeout(_esperaTimeoutId);
            _esperaTimeoutId = null;
        }

        chrome.storage.local.remove([
            'bloqueoTemporalZoom',
            'ultimoRastreoTimestamp',
            'historialReciente'
        ]).then(() => {
            return chrome.storage.local.set({ enProgreso: false });
        }).then(() => {
            enviarMensajePopup({ tipo: 'FIN_RASTREO', motivo: 'reinicio_forzado' });
            sendResponse({ ok: true, reiniciado: true });
        }).catch(err => {
            chrome.storage.local.set({ enProgreso: false });
            sendResponse({ ok: true, reiniciado: true, error: err.message });
        });
        return true;
    }

    if (request.tipo === 'OBTENER_ESTADO') {
        chrome.storage.local.get([
            'enProgreso',
            'autoCheckActivo',
            'ultimoRastreoTimestamp',
            'estadisticasHistoricas',
            'historialReciente'
        ]).then(data => {
            // Si la memoria del SW dice que no está en progreso, forzar storage
            const realProgreso = _rastreoEnProgreso;
            if (!realProgreso && data.enProgreso) {
                chrome.storage.local.set({ enProgreso: false });
            }

            sendResponse({
                enProgreso: realProgreso,
                autoCheckActivo: data.autoCheckActivo !== false,
                ultimoRastreoTimestamp: data.ultimoRastreoTimestamp || null,
                estadisticasHistoricas: data.estadisticasHistoricas || { entregadas: 0, novedades: 0, verificadas: 0 },
                historialReciente: data.historialReciente || []
            });
        });
        return true;
    }

    if (request.tipo === 'TOGGLE_AUTO_CHECK') {
        configurarAlarmasProgramadas(Boolean(request.activo)).then(() => {
            sendResponse({ ok: true, activo: request.activo });
        });
        return true;
    }

    // =========================================================================
    // 6. MODO ASISTIDO INTERACTIVO (ABRIR PORTAL, PROCESAR Y CERRAR)
    // =========================================================================

    if (request.action === 'ABRIR_ASISTIDO' || request.tipo === 'ABRIR_ASISTIDO') {
        const { guia, agencia, pedidoId, cliente, url } = request;
        const carrier = detectarCarrier(agencia);
        const targetUrl = url || construirUrlRastreo(carrier, guia);

        chrome.tabs.create({ url: targetUrl, active: true }).then(async (tab) => {
            const datosAsistido = {
                guia,
                agencia: carrier?.nombre || agencia || 'Encomienda',
                idAgencia: carrier?.id || (agencia || '').toLowerCase(),
                pedidoId,
                cliente,
                url: targetUrl
            };

            // 1. Persistir sesión en storage.session asociada al tabId
            const claveSesion = `asistido_${tab.id}`;
            await sessionStore.set({ [claveSesion]: datosAsistido });

            // Inyección inicial con breve margen por si la página carga muy rápido
            setTimeout(() => {
                inyectarOverlayAsistido(tab.id, datosAsistido);
            }, 2500);

            sendResponse({ ok: true, tabId: tab.id });
        }).catch(err => {
            sendResponse({ ok: false, error: err.message });
        });
        return true;
    }

    if (request.action === 'CANCELAR_MODO_ASISTIDO' || request.tipo === 'CANCELAR_MODO_ASISTIDO') {
        const tabId = sender?.tab?.id || request.tabId;
        if (tabId) {
            sessionStore.remove(`asistido_${tabId}`).catch(() => {});
        }
        sendResponse({ ok: true });
        return true;
    }

    if (request.action === 'PROCESAR_RESULTADO_ASISTIDO' || request.tipo === 'PROCESAR_RESULTADO_ASISTIDO') {
        (async () => {
            try {
                const { textoExtraido, datosEstructurados, guia, pedidoId, agencia } = request;
                const tabId = sender?.tab?.id || request.tabId;
                const carrier = detectarCarrier(agencia);

                // Clasificar estatus: priorizar datos estructurados si vienen de extractor especializado
                let normalizado;
                if (datosEstructurados && (datosEstructurados.estado || datosEstructurados.estadoEstandar)) {
                    normalizado = {
                        estado: datosEstructurados.estadoEstandar || datosEstructurados.estado,
                        detalle: datosEstructurados.resumen || 'Estatus procesado',
                        resumen: datosEstructurados.resumen || 'Estatus procesado',
                        historialMovimientos: datosEstructurados.historialMovimientos || []
                    };
                } else {
                    normalizado = clasificarEstatus(textoExtraido);
                }

                // 1. Obtener pedido desde Firestore
                let ped = null;
                if (pedidoId) {
                    try {
                        const urlDoc = `${FIRESTORE_BASE_URL}/pedidos/${pedidoId}?key=${FIREBASE_CONFIG.apiKey}`;
                        const respDoc = await fetch(urlDoc);
                        if (respDoc.ok) {
                            const rawDoc = await respDoc.json();
                            ped = parseFirestoreDoc(rawDoc);
                        }
                    } catch (ePed) {
                        console.error("Error obteniendo pedido en asistido:", ePed);
                    }
                }

                let pedidoEntregado = false;
                let pedidoEnCasillero = false;

                if (ped) {
                    let guias = Array.isArray(ped.guiasEnvio) && ped.guiasEnvio.length > 0 ? ped.guiasEnvio : [];
                    const rawTrack = ped.tracking || ped.trackingMotorizado || ped.ultimaGuiaAsignada;
                    if (rawTrack && guias.length === 0) {
                        const trackings = rawTrack.split(/[,;/]+/).map(s => s.trim()).filter(Boolean);
                        guias = trackings.map(num => ({
                            numero: num,
                            agencia: ped.agenciaEnvio || ped.envio || carrier.nombre,
                            estadoRastreo: 'EN_TRANSITO',
                            destinatario: ped.cliente || '',
                            tipoTramo: carrier.categoria === 'INTERNACIONAL' ? 'IMPORTACION' : 'ENTREGA_CLIENTE'
                        }));
                    }

                    let guiaEncontrada = guias.find(g => (g.numero || '').toLowerCase() === (guia || '').toLowerCase());
                    if (!guiaEncontrada) {
                        guiaEncontrada = {
                            numero: guia,
                            agencia: carrier.nombre,
                            estadoRastreo: normalizado.estado,
                            tipoTramo: carrier.categoria === 'INTERNACIONAL' ? 'IMPORTACION' : 'ENTREGA_CLIENTE',
                            destinatario: ped.cliente || ''
                        };
                        guias.push(guiaEncontrada);
                    }

                    // Actualizar datos de la guía
                    guiaEncontrada.estadoRastreo = normalizado.estado;
                    guiaEncontrada.ultimaRevision = new Date().toISOString();
                    guiaEncontrada.ultimoDetalleRastreo = `[Modo Asistido] ${normalizado.detalle || normalizado.resumen}`;
                    guiaEncontrada.urlRastreo = construirUrlRastreo(carrier, guia);

                    if (datosEstructurados?.historialMovimientos && datosEstructurados.historialMovimientos.length > 0) {
                        guiaEncontrada.historialMovimientos = datosEstructurados.historialMovimientos;
                    }
                    if (datosEstructurados?.estado) {
                        guiaEncontrada.estadoCodigo = datosEstructurados.estado;
                    }

                    if (normalizado.estado === ESTADOS_ESTANDAR.ENTREGADO) {
                        guiaEncontrada.entregado = true;
                    }

                    if (guiaEncontrada.tipoTramo === 'IMPORTACION' && normalizado.estado === ESTADOS_ESTANDAR.ENTREGADO) {
                        guiaEncontrada.recibidaImportacion = true;
                    }

                    // Regla Multi-Guía
                    const camposActualizar = {
                        guiasEnvio: guias,
                        ultimaRevisionRastreo: new Date().toISOString()
                    };
                    const fieldPaths = ['guiasEnvio', 'ultimaRevisionRastreo'];

                    const estadoActualPedido = (ped.estado || '').toLowerCase();
                    const guiasImportacion = guias.filter(g => g.tipoTramo === 'IMPORTACION');
                    const guiasEntregaCliente = guias.filter(g => g.tipoTramo !== 'IMPORTACION');

                    // Regla A: Importación
                    if (guiasImportacion.length > 0) {
                        const todasImpEntregadas = guiasImportacion.every(g => g.recibidaImportacion === true || (g.estadoRastreo || '').toUpperCase() === ESTADOS_ESTANDAR.ENTREGADO);
                        if (todasImpEntregadas && !['en casillero / listo para despacho', 'despachado', 'entregado'].includes(estadoActualPedido)) {
                            camposActualizar.estado = 'En Casillero / Listo para Despacho';
                            fieldPaths.push('estado');
                            pedidoEnCasillero = true;
                            try {
                                chrome.notifications.create({
                                    type: 'basic',
                                    iconUrl: 'icons/icon-128.png',
                                    title: '📦 ¡Llegó repuesto de Amazon! (UPS/DHL)',
                                    message: `El pedido #${ped.id} (${ped.cliente || 'Cliente'}) ya fue recibido en casillero y está listo para despacho.`,
                                    priority: 2
                                });
                            } catch (eN) {}
                        }
                    }

                    // Regla B: Entrega al Cliente
                    // Solo marcar como 'Entregado' si el 100% de las guías de ENTREGA AL CLIENTE están entregadas
                    if (guiasEntregaCliente.length > 0) {
                        const todasCliEntregadas = guiasEntregaCliente.every(g => g.entregado === true || (g.estadoRastreo || '').toUpperCase() === ESTADOS_ESTANDAR.ENTREGADO);
                        if (todasCliEntregadas && estadoActualPedido !== 'entregado') {
                            camposActualizar.estado = 'Entregado';
                            camposActualizar.fechaEntrega = new Date().toLocaleDateString('es-VE');
                            fieldPaths.push('estado', 'fechaEntrega');
                            pedidoEntregado = true;
                            try {
                                chrome.notifications.create({
                                    type: 'basic',
                                    iconUrl: 'icons/icon-128.png',
                                    title: '🎉 ¡Pedido Entregado! - Inversiones FB Parts',
                                    message: `El pedido #${ped.id} de ${ped.cliente || 'Cliente'} (${guias.length} bulto/s) ha sido confirmado como ENTREGADO en destino.`,
                                    priority: 2
                                });
                            } catch (eN) {}
                        }
                    }

                    await actualizarPedidoFirestore(ped.id, camposActualizar, fieldPaths);

                    // Sincronizar espejo público sanitizado para clientes
                    await sincronizarTrackingPublico({
                        codigoGuia: guia,
                        pedido: ped,
                        carrier,
                        normalizado,
                        datosEstructurados
                    });
                }

                // 2. Guardar en historial local con deduplicación estricta
                const itemHistorial = {
                    numero: guia,
                    agencia: carrier.nombre,
                    tipoTramo: carrier.categoria === 'INTERNACIONAL' ? 'IMPORTACION' : 'ENTREGA_CLIENTE',
                    cliente: ped?.cliente || 'Cliente',
                    pedidoId: pedidoId,
                    estadoRastreo: normalizado.estado,
                    resumen: `[Modo Asistido] ${normalizado.detalle || normalizado.resumen}`,
                    requiereCaptcha: false,
                    urlRastreo: construirUrlRastreo(carrier, guia),
                    fecha: new Date().toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' })
                };

                await guardarEnHistorial(itemHistorial);

                // 3. Buscar si hay una siguiente guía pendiente para asistir
                let siguienteGuia = null;
                try {
                    const pendientes = await obtenerPedidosPendientesFirestore();
                    for (const p of pendientes) {
                        const gList = Array.isArray(p.guiasEnvio) ? p.guiasEnvio : [];
                        const pendG = gList.find(g => {
                            const num = (g.numero || '').toLowerCase();
                            const curr = (guia || '').toLowerCase();
                            const estatus = (g.estadoRastreo || '').toUpperCase().trim();
                            const agenciaTexto = g.agencia || p.agenciaEnvio || p.envio || '';
                            return num !== curr && estatus !== ESTADOS_ESTANDAR.ENTREGADO && esGuiaValidaParaRastreo(g.numero, agenciaTexto);
                        });
                        if (pendG) {
                            const carrPend = detectarCarrier(pendG.agencia || p.agenciaEnvio || p.envio);
                            if (carrPend) {
                                siguienteGuia = {
                                    numero: pendG.numero,
                                    agencia: carrPend.nombre,
                                    pedidoId: p.id,
                                    cliente: p.cliente || 'Cliente',
                                    urlRastreo: construirUrlRastreo(carrPend, pendG.numero)
                                };
                                break;
                            }
                        }
                    }
                } catch (eNext) {}

                // Limpieza de sesión en storage.session tras éxito al actualizar Firebase
                if (tabId) {
                    await sessionStore.remove(`asistido_${tabId}`);
                }

                sendResponse({
                    ok: true,
                    estado: normalizado.estado,
                    resumen: normalizado.resumen,
                    pedidoEntregado,
                    pedidoEnCasillero,
                    siguienteGuia
                });
            } catch (errAsist) {
                console.error("Error en PROCESAR_RESULTADO_ASISTIDO:", errAsist);
                sendResponse({ ok: false, error: errAsist.message });
            }
        })();
        return true;
    }

    if (request.action === 'CERRAR_TAB_ACTUAL' || request.tipo === 'CERRAR_TAB_ACTUAL') {
        const tabId = sender?.tab?.id || request.tabId;
        if (tabId) {
            sessionStore.remove(`asistido_${tabId}`).catch(() => {});
            chrome.tabs.remove(tabId).catch(() => {});
        }
        sendResponse({ ok: true });
        return true;
    }
});

// =========================================================================
// 7. GESTOR DE SESIONES PERSISTENTES Y AUTO-INYECCIÓN EN RECARGAS (MODO ASISTIDO)
// =========================================================================

async function inyectarOverlayAsistido(tabId, sesion) {
    try {
        const tab = await chrome.tabs.get(tabId);
        if (!tab || !tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://')) {
            return;
        }

        await chrome.scripting.executeScript({
            target: { tabId },
            func: (datos) => {
                window.__FB_PARTS_ASISTIDO__ = datos;
            },
            args: [sesion]
        });

        await chrome.scripting.executeScript({
            target: { tabId },
            files: ['assistedOverlay.js']
        });
    } catch (err) {
        console.warn(`[Modo Asistido] Inyección no aplicada en tab ${tabId}:`, err.message);
    }
}

// Listener persistente: re-inyecta el overlay asistido cada vez que la pestaña termine de recargar (Turnstile / búsqueda)
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete') {
        try {
            const claveSesion = `asistido_${tabId}`;
            const res = await sessionStore.get(claveSesion);
            const sesion = res[claveSesion];
            if (sesion) {
                await inyectarOverlayAsistido(tabId, sesion);
            }
        } catch (e) {
            console.warn(`[Modo Asistido] Error en onUpdated tab ${tabId}:`, e);
        }
    }
});

// Limpieza automática cuando el usuario cierra la pestaña
chrome.tabs.onRemoved.addListener((tabId) => {
    sessionStore.remove(`asistido_${tabId}`).catch(() => {});
});

chrome.runtime.onInstalled.addListener(async () => {
    console.log("🚀 FB Parts Tracker Extension inicializada.");
    const data = await chrome.storage.local.get('autoCheckActivo');
    configurarAlarmasProgramadas(data.autoCheckActivo !== false);
});
