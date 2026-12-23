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
    detectarCarrierInternacional,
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
let _todosPedidosCacheExt = [];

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

function formatearCodigoFBPExt(numero) {
    const n = parseInt(String(numero || '').replace(/\D+/g, ''), 10);
    if (!n || n <= 0) return '';
    return `FBP-${String(n).padStart(6, '0')}`;
}

function obtenerCorrelativoPedidoExt(ped, listaTodos = []) {
    const baseList = (Array.isArray(listaTodos) && listaTodos.length > 0) ? listaTodos : _todosPedidosCacheExt;
    const npExist = parseInt(ped?.numeroPedido || ped?.correlativo || ped?.ordenId || 0, 10);
    if (npExist > 0) {
        return { numCorrelativo: npExist, codigoFBP: formatearCodigoFBPExt(npExist) };
    }
    const matchFbp = String(ped?.codigoGuiaPublica || '').trim().match(/^FBP-(\d+)$/i);
    if (matchFbp) {
        const n = parseInt(matchFbp[1], 10);
        if (n > 0) return { numCorrelativo: n, codigoFBP: formatearCodigoFBPExt(n) };
    }

    if (Array.isArray(baseList) && baseList.length > 0 && ped?.id) {
        const ordenados = [...baseList].sort((a, b) => {
            const ta = Number(a.timestamp || 0) || 0;
            const tb = Number(b.timestamp || 0) || 0;
            if (ta !== tb) return ta - tb;
            return String(a.id || '').localeCompare(String(b.id || ''));
        });
        const yaOcupado = (n) => baseList.some(p => p.id !== ped.id && parseInt(p.numeroPedido || p.correlativo || 0, 10) === n);
        const pos = ordenados.findIndex(p => p.id === ped.id);
        let cand = pos >= 0 ? (pos + 1) : (baseList.length + 1);
        while (yaOcupado(cand)) cand++;
        return { numCorrelativo: cand, codigoFBP: formatearCodigoFBPExt(cand) };
    }

    const digits = String(ped?.id || '').replace(/\D+/g, '');
    const fbNum = digits ? (parseInt(digits.slice(-5), 10) || 1) : 1;
    return { numCorrelativo: fbNum, codigoFBP: formatearCodigoFBPExt(fbNum) };
}

function detectarPaisDesdeTextoIntl(texto, fallback = 'Origen Internacional') {
    const low = String(texto || '').toLowerCase();
    if (/\b(brasil|brazil|correios|jadlog|curitiba|sao\s+paulo|s[aã]o\s+paulo|guarulhos|campinas|rio\s+de\s+janeiro|objeto\s+postado|encaminhado|br$)\b/i.test(low)) return 'Brasil';
    if (/\b(united\s+states|usa|u\.s\.|miami|doral|hialeah|medley|orlando|fort\s+lauderdale|cincinnati|memphis|louisville|new\s+york|newark|houston|los\s+angeles|usps|\bfl\b|\bny\b|\btx\b|\bca\b)\b/i.test(low)) return 'Estados Unidos';
    if (/\b(china|shenzhen|guangzhou|hong\s+kong|shanghai|beijing|cainiao|yanwen|sf\s+express)\b/i.test(low)) return 'China';
    if (/\b(panam[aá]|ciudad\s+de\s+panama|col[oó]n)\b/i.test(low)) return 'Panamá';
    if (/\b(espa[ñn]a|spain|madrid|barcelona|alemania|germany|frankfurt|leipzig|italia|italy|francia|france|europa|europe)\b/i.test(low)) return 'Europa';
    return fallback || 'Origen Internacional';
}

/**
 * Sanitiza y anonimiza al 100% eventos de couriers mundiales antes de guardar en Firebase.
 * Prohibido filtrar números de guía extranjeros, códigos de vuelo, couriers ni proveedores/casilleros.
 */
export function sanitizarEventosInternacionales(eventosCrudos = [], courierInterno = '', textoCrudo = '', trackingPrivado = '', paisFallback = 'Origen Internacional') {
    const corpusTexto = [
        textoCrudo,
        courierInterno,
        ...(Array.isArray(eventosCrudos) ? eventosCrudos.map(e => `${e.estatus || ''} ${e.ubicacion || ''} ${e.oficina || ''}`) : [])
    ].join(' ');
    const paisGeneral = detectarPaisDesdeTextoIntl(corpusTexto, paisFallback);

    const limpiarTokenPriv = (s) => {
        let out = String(s || '');
        if (trackingPrivado && String(trackingPrivado).trim().length >= 4) {
            const tokens = String(trackingPrivado).trim().split(/[\s,;/]+/).filter(t => t.length >= 4);
            tokens.forEach(tok => {
                out = out.replace(new RegExp(tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
            });
        }
        return out
            .replace(/\b1Z[0-9A-Z]{10,20}\b/gi, '')
            .replace(/\b[A-Z]{2}\d{9}[A-Z]{2}\b/gi, '')
            .replace(/\b(?:AWB|MAWB|HAWB|FLIGHT|VUELO|MANIFIESTO|TRACKING|GUIA|GUÍA)[:#\s-]*[A-Z0-9-]{4,25}\b/gi, '')
            .replace(/\b\d{8,24}\b/g, '')
            .replace(/\b(DHL(\s+Express|\s+eCommerce)?|UPS(\s*\(Amazon\))?|USPS|FedEx(\s+Global)?|Correios(\s+do\s+Brasil)?|Jadlog|17TRACK|LATAM\s+Cargo|Amazon(\s+Logistics)?|Yanwen|Cainiao|SF\s+Express|Royal\s+Mail|DPD|GLS|TNT|Aramex|Blue\s+Express)\b/gi, 'Operador Logístico')
            .replace(/\b(Miami|Doral|Hialeah|Medley|Fort\s+Lauderdale|Orlando|Cincinnati|New\s+York|Newark|Jamaica|Queens|Houston|Memphis|Louisville|Ontario|Los\s+Angeles|Curitiba|Sao\s+Paulo|São\s+Paulo|Guarulhos|Campinas|Rio\s+de\s+Janeiro|Shenzhen|Guangzhou|Hong\s+Kong|Shanghai|Panama\s+City|Ciudad\s+de\s+Panama|Colon|Madrid|Barcelona|Frankfurt|Leipzig)\b(,?\s*[A-Z]{2})?/gi, paisGeneral)
            .replace(/\s{2,}/g, ' ')
            .trim();
    };

    const traducirHitoCorporativo = (estatusRaw, ubicRaw, fechaRaw, horaRaw) => {
        const combinado = `${estatusRaw || ''} ${ubicRaw || ''}`.toLowerCase();
        const paisHito = detectarPaisDesdeTextoIntl(combinado, paisGeneral);
        let estatusLimpio = '';
        let ubicacionLimpia = paisHito;

        if (/\b(delivered|entregad[oa]|objeto\s+entregue|entrega\s+efetuada|entregue\s+ao|signed\s+by|received\s+by|left\s+at|caracas|centro\s+log[ií]stico|casillero)\b/i.test(combinado)) {
            estatusLimpio = 'Recibido en Centro Logístico F&B Parts — Caracas (Listo para despacho nacional)';
            ubicacionLimpia = 'Caracas, Venezuela';
        } else if (/\b(cleared\s+customs|customs\s+cleared|libera[cç][aã]o\s+aduaneira|desaduan|liberaci[oó]n\s+aduanal)\b/i.test(combinado)) {
            estatusLimpio = 'Proceso aduanal completado';
            ubicacionLimpia = 'Maiquetía, Venezuela';
        } else if (/\b(maiquet[ií]a|venezuela|customs|aduan|fiscaliza[cç][aã]o)\b/i.test(combinado)) {
            estatusLimpio = 'Arribo a Venezuela — Aeropuerto Internacional de Maiquetía';
            ubicacionLimpia = 'Maiquetía, Venezuela';
        } else if (/\b(in\s+transit|em\s+tr[aâ]nsito|departed|encaminhado|on\s+the\s+way|out\s+for\s+delivery|saiu\s+para\s+entrega|outbound|arrived\s+at\s+facility|en\s+tr[aá]nsito|transporte|flight)\b/i.test(combinado)) {
            estatusLimpio = 'En tránsito aéreo internacional hacia Venezuela';
            ubicacionLimpia = paisHito;
        } else if (/\b(picked\s+up|received|postado|objeto\s+postado|origin|shipment\s+information|label\s+created|processed|order\s+processed|recolectad|recibid)\b/i.test(combinado)) {
            estatusLimpio = `Despachado desde plataforma logística internacional (${paisHito})`;
            ubicacionLimpia = paisHito;
        } else {
            const textoLimpio = limpiarTokenPriv(estatusRaw);
            if (textoLimpio.length >= 6) {
                estatusLimpio = `En tránsito aéreo internacional hacia Venezuela (${paisHito})`;
            }
        }

        if (!estatusLimpio) return null;
        return {
            tramo: 'internacional',
            fecha: String(fechaRaw || '').trim() || new Date().toLocaleDateString('es-VE'),
            hora: String(horaRaw || '').trim(),
            ubicacion: ubicacionLimpia,
            estatus: estatusLimpio,
            oficina: 'Logística Internacional F&B Parts'
        };
    };

    const salida = [];
    const vistos = new Set();

    const listaFuente = Array.isArray(eventosCrudos) && eventosCrudos.length > 0 ? eventosCrudos : [];
    listaFuente.forEach(ev => {
        const trad = traducirHitoCorporativo(ev.estatus, ev.ubicacion, ev.fecha, ev.hora);
        if (trad) {
            const k = `${trad.fecha.toUpperCase()}|${trad.estatus.toUpperCase()}`;
            if (!vistos.has(k)) {
                vistos.add(k);
                salida.push({ paso: salida.length + 1, ...trad });
            }
        }
    });

    if (salida.length === 0 && textoCrudo) {
        const lineas = String(textoCrudo).split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 6);
        let ultimaFecha = new Date().toLocaleDateString('es-VE');
        lineas.forEach(l => {
            const mD = l.match(/(\d{1,4}[\/\-]\d{1,2}[\/\-]\d{2,4})/);
            if (mD) {
                const p = mD[1].split(/[\/\-]/);
                ultimaFecha = p[0].length === 4 ? `${p[2].padStart(2,'0')}/${p[1].padStart(2,'0')}/${p[0]}` : `${p[0].padStart(2,'0')}/${p[1].padStart(2,'0')}/${p[2].length === 2 ? '20'+p[2] : p[2]}`;
            }
            const mT = l.match(/(\d{1,2}:\d{2}(?:\s*(?:AM|PM))?)/i);
            const trad = traducirHitoCorporativo(l, '', ultimaFecha, mT ? mT[1] : '');
            if (trad) {
                const k = `${trad.fecha.toUpperCase()}|${trad.estatus.toUpperCase()}`;
                if (!vistos.has(k)) {
                    vistos.add(k);
                    salida.push({ paso: salida.length + 1, ...trad });
                }
            }
        });
    }

    return { paisOrigen: paisGeneral, eventos: salida };
}

/**
 * Consulta pedidos activos desde Firestore
 * Incluye: pedidos pendientes nacionales Y pedidos con trackingInternacionalInterno activo (!importacionCompletada)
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
        _todosPedidosCacheExt = pedidos;

        // Filtrar pedidos pendientes de encomienda nacional o importación internacional activa
        return pedidos.filter(ped => {
            const estadoGlobal = (ped.estado || '').toLowerCase().trim();
            if (['entregado', 'anulado', 'cancelado', 'devuelto'].includes(estadoGlobal)) {
                return false;
            }

            const tieneIntlActivo = Boolean(String(ped.trackingInternacionalInterno || '').trim()) && ped.importacionCompletada !== true;
            if (tieneIntlActivo) return true;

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
async function sincronizarTrackingPublico({ codigoGuia, codigoGuiaPublica, numeroPedido, pedido, carrier, normalizado, datosEstructurados }) {
    if (!codigoGuia && !pedido?.id) return false;
    try {
        const { numCorrelativo, codigoFBP } = obtenerCorrelativoPedidoExt(pedido || {}, _todosPedidosCacheExt);
        const fbpFinal = codigoGuiaPublica || codigoFBP;
        const numPedidoFinal = numeroPedido || numCorrelativo;

        const carrierNombreRaw = carrier?.nombre || (typeof carrier === 'string' ? carrier : 'Encomienda');
        const esSoloInternacional = (carrier?.categoria === 'INTERNACIONAL' || datosEstructurados?.esImportacionSinGuiaNac === true);
        const trackingPrivStr = String(pedido?.trackingInternacionalInterno || '').trim();

        const tokensPriv = trackingPrivStr.toLowerCase().split(/[\s,;/]+/).filter(t => t.length >= 4);
        const limpiarPriv = (txt) => {
            let s = String(txt || '').replace(/\b(dhl(\s+express|\s+ecommerce)?|ups|usps|fedex|correios(\s+do\s+brasil)?|jadlog|17track)\b/gi, 'Logística Internacional F&B Parts');
            tokensPriv.forEach(tok => {
                s = s.replace(new RegExp(tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
            });
            return s.replace(/\b1Z[0-9A-Z]{10,20}\b/gi, '').replace(/\s{2,}/g, ' ').trim();
        };

        let courierTipo = 'ENCOMIENDA';
        const cLower = carrierNombreRaw.toLowerCase();
        if (esSoloInternacional) courierTipo = 'INVERSIONES F&B PARTS';
        else if (cLower.includes('zoom')) courierTipo = 'ZOOM';
        else if (cLower.includes('tealca')) courierTipo = 'TEALCA';
        else if (cLower.includes('motorizado') || cLower.includes('delivery')) courierTipo = 'DELIVERY CARACAS';
        else if (cLower.includes('mrw')) courierTipo = 'MRW';
        else if (cLower.includes('liberty')) courierTipo = 'LIBERTY EXPRESS';
        else if (cLower.includes('handling')) courierTipo = 'HANDLING';
        else if (cLower.includes('intercargo')) courierTipo = 'INTERCARGO';
        else if (cLower.includes('rlu')) courierTipo = 'RLU CARGO';

        const carrierPublico = esSoloInternacional ? 'Inversiones F&B Parts' : carrierNombreRaw;

        const esEmpresaPublica = (nom, r = '') => {
            const rifN = String(r || '').trim().toUpperCase();
            if (/^[JG](?:-|\s|\d|$)/.test(rifN)) return true;
            const rawN = String(nom || '').trim().replace(/\s+/g, ' ');
            if (!rawN) return false;
            const nNorm = rawN.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            if (/(?:^|[\s,./(;-])(C\.?\s*A\.?|S\.?\s*A\.?|S\.?\s*R\.?\s*L\.?|C\.?\s*POR\s*A\.?|S\.?\s*A\.?\s*S\.?|F\.?\s*P\.?|LTDA\.?|L\.?\s*T\.?\s*D\.?\s*A\.?)(?=$|[\s,.)/;-])/i.test(nNorm)) return true;
            return /\b(SEGUROS?|ASEGURADORAS?|SERVICIOS?|INVERSIONES|COMERCIAL(?:IZADORA)?|CORPORACION|GRUPO|TALLER(?:ES)?|AUTO(?:MOTRIZ|PARTES|REPUESTOS|MOBILE?S?)?|REPUESTOS?|INDUSTRIAS?|DISTRIBUIDORAS?|SUMINISTROS?|IMPORTADORA|CONSTRUCTORA|CLINICA|HOSPITAL|FARMACIA|CONDOMINIO|ASOCIACION|FUNDACION|BANCO|TRANSPORTE(?:S)?|LOGISTICA|MANTENIMIENTO|TECNOLOGIA|CONSUL(?:TORA|TORES)|FERRETERIA|MOTORS?|PARTS)\b/i.test(nNorm);
        };
        const formatearDestinatarioPublico = (nom, r = '') => {
            const limpio = String(nom || '').trim().replace(/\s+/g, ' ');
            if (!limpio) return 'Cliente F&B';
            if (esEmpresaPublica(limpio, r)) return limpio.toUpperCase();
            const parts = limpio.split(/\s+/);
            if (parts.length >= 2) {
                const ini = parts[1].replace(/^[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9]/, '').charAt(0) || parts[1].charAt(0);
                return ini ? `${parts[0]} ${ini.toUpperCase()}.` : parts[0];
            }
            return parts[0];
        };
        const clienteSanitizado = formatearDestinatarioPublico(pedido?.cliente, pedido?.rif || pedido?.clienteRif || '');

        let estadoClave = 'en_transito';
        const estatusEstandar = (datosEstructurados?.estadoEstandar || normalizado?.estado || '').toUpperCase();
        const estatusCodigo = (datosEstructurados?.estado || '').toLowerCase();

        if (esSoloInternacional) {
            const ultMov = Array.isArray(datosEstructurados?.historialMovimientos) && datosEstructurados.historialMovimientos.length > 0
                ? datosEstructurados.historialMovimientos[datosEstructurados.historialMovimientos.length - 1]
                : null;
            const enCentroCcs = (estatusCodigo === 'entregado' || estatusEstandar === ESTADOS_ESTANDAR.ENTREGADO || /centro\s+log[ií]stico|caracas|listo\s+para\s+despacho/i.test(`${ultMov?.estatus || ''} ${normalizado?.resumen || ''}`));
            estadoClave = enCentroCcs ? 'en_sucursal' : 'en_transito';
        } else {
            if (estatusCodigo === 'entregado' || estatusEstandar === ESTADOS_ESTANDAR.ENTREGADO) {
                estadoClave = 'entregado';
            } else if (estatusCodigo === 'en_sucursal' || estatusEstandar === ESTADOS_ESTANDAR.LISTO_RETIRO || estatusEstandar === 'EN_SUCURSAL') {
                estadoClave = 'en_sucursal';
            } else if (estatusCodigo === 'en_origen' || estatusEstandar === 'EN_ORIGEN') {
                estadoClave = 'en_origen';
            } else {
                estadoClave = 'en_transito';
            }
        }

        const movimientosCrudos = (datosEstructurados?.historialMovimientos && datosEstructurados.historialMovimientos.length > 0)
            ? datosEstructurados.historialMovimientos
            : (normalizado?.historialMovimientos || []);

        const movimientosNacionales = esSoloInternacional ? [] : movimientosCrudos.map(m => ({
            ...m,
            estatus: limpiarPriv(m.estatus),
            ubicacion: limpiarPriv(m.ubicacion),
            tramo: m.tramo || 'nacional'
        }));

        // Preservar y sanear eventos de Tramo Internacional (de pedido o doc previo)
        const rawIntlPedido = pedido?.eventosInternacionales || pedido?.tramoInternacionalEventos;
        let eventosInternacionales = esSoloInternacional
            ? movimientosCrudos.map(m => ({ ...m, tramo: 'internacional', oficina: 'Logística Internacional F&B Parts' }))
            : (Array.isArray(rawIntlPedido) ? rawIntlPedido.map(m => ({ ...m, tramo: 'internacional', estatus: limpiarPriv(m.estatus), ubicacion: limpiarPriv(m.ubicacion), oficina: 'Logística Internacional F&B Parts' })) : []);

        const codigoDocPrincipal = esSoloInternacional ? fbpFinal : String(codigoGuia).trim();
        const urlPrincipal = `${FIRESTORE_BASE_URL}/tracking_publico/${encodeURIComponent(codigoDocPrincipal)}?key=${FIREBASE_CONFIG.apiKey}`;

        if (!esSoloInternacional && eventosInternacionales.length === 0) {
            try {
                const respPrev = await fetch(urlPrincipal);
                if (respPrev.ok) {
                    const docPrev = parseFirestoreDoc(await respPrev.json());
                    const intlPrev = Array.isArray(docPrev?.historialMovimientos)
                        ? docPrev.historialMovimientos.filter(m => m && m.tramo === 'internacional')
                        : [];
                    if (intlPrev.length > 0) {
                        eventosInternacionales = intlPrev;
                    }
                }
            } catch (ePrev) {}
        }

        const vistosMov = new Set();
        const movimientos = [];
        [...movimientosNacionales, ...eventosInternacionales].forEach(ev => {
            const key = `${ev.tramo || 'nacional'}|${String(ev.fecha || '').toUpperCase()}|${String(ev.estatus || '').toUpperCase()}`;
            if (!vistosMov.has(key)) {
                vistosMov.add(key);
                movimientos.push(ev);
            }
        });

        const estadoTextoSeguro = esSoloInternacional
            ? (estadoClave === 'en_sucursal'
                ? 'Recibido en Centro Logístico F&B Parts — Caracas (Listo para envío nacional)'
                : 'En tránsito logístico internacional hacia Venezuela')
            : limpiarPriv(datosEstructurados?.resumen || normalizado?.resumen || normalizado?.detalle || 'En tránsito hacia destino');

        const docPublico = {
            codigoGuia: esSoloInternacional ? fbpFinal : String(codigoGuia).trim(),
            codigoGuiaPublica: fbpFinal,
            numeroPedido: numPedidoFinal,
            ordenId: String(numPedidoFinal),
            pedidoId: pedido?.id || '',
            courier: courierTipo,
            agencia: carrierPublico,
            destinatario: clienteSanitizado,
            cliente: clienteSanitizado,
            paisOrigenInternacional: pedido?.paisOrigenInternacional || '',
            estadoActual: estadoClave,
            estadoTexto: estadoTextoSeguro,
            fechaEmision: pedido?.fecha || new Date().toLocaleDateString('es-VE'),
            fechaActualizacion: new Date().toISOString(),
            ciudadDestino: esSoloInternacional ? 'Venezuela' : (datosEstructurados?.ciudad || pedido?.rutasMotorizado || ''),
            urlOficial: esSoloInternacional ? '' : (carrier ? construirUrlRastreo(carrier, codigoGuia) : ''),
            historialMovimientos: movimientos
        };

        const fields = {};
        for (const [k, v] of Object.entries(docPublico)) {
            fields[k] = toFirestoreValue(v);
        }

        const patchUrl = async (targetDocId) => {
            if (!targetDocId) return false;
            const u = `${FIRESTORE_BASE_URL}/tracking_publico/${encodeURIComponent(targetDocId)}?key=${FIREBASE_CONFIG.apiKey}`;
            const r = await fetch(u, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields })
            });
            return r.ok;
        };

        // Guardar en tracking_publico/{codigoFBP} y tracking_publico/{pedidoId} (y tracking_publico/{guiaNacional} si aplica)
        const okMain = await patchUrl(codigoDocPrincipal);
        if (fbpFinal && fbpFinal !== codigoDocPrincipal) {
            await patchUrl(fbpFinal);
        }
        if (pedido?.id && pedido.id !== codigoDocPrincipal) {
            await patchUrl(pedido.id);
        }

        if (!okMain) {
            console.warn(`[Tracking Público] Aviso actualizando tracking_publico/${codigoDocPrincipal}`);
            return false;
        }
        console.log(`✅ [Tracking Público] Sincronizado tracking_publico/${codigoDocPrincipal} (${estadoClave})`);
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

        // 3. CASO GENÉRICO Y PORTALES MUNDIALES (DHL, UPS, USPS, FedEx, Correios, 17TRACK, Liberty, MRW, Handling, Intercargo, RLU)
        if (carrier.inputSelector && carrier.submitSelector) {
            try {
                await chrome.scripting.executeScript({
                    target: { tabId: tab.id },
                    func: (inSel, subSel, num) => {
                        const input = document.querySelector(inSel);
                        if (input && !input.value) {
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
                            const btn = document.querySelector(subSel);
                            if (btn) btn.click();
                        }
                    },
                    args: [carrier.inputSelector, carrier.submitSelector, numeroGuia]
                });
            } catch (errForm) {
                // Si la inyección falló, continuar
            }
        }

        // Breve espera para renderizado (mayor tolerancia en SPA internacionales)
        await esperarConCancelacion(carrier.waitMs || (carrier.categoria === 'INTERNACIONAL' ? 3800 : 2200));

        if (_cancelarRastreo) return { exito: false, texto: '', error: 'Cancelado' };

        // Inyectar script inteligente para extraer texto y timeline de portales nacionales e internacionales
        const injection = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: (selector, esIntl) => {
                try {
                    const el = selector ? document.querySelector(selector) : document.body;
                    const texto = el ? el.innerText : (document.body ? document.body.innerText : '');
                    const movimientos = [];
                    if (esIntl) {
                        const vistos = new Set();
                        const agregar = (fecha, hora, estatus, ubicacion) => {
                            const st = String(estatus || '').replace(/\s+/g, ' ').trim();
                            if (!st || st.length < 4) return;
                            const k = `${fecha}|${st.toUpperCase()}`;
                            if (!vistos.has(k)) {
                                vistos.add(k);
                                movimientos.push({
                                    paso: movimientos.length + 1,
                                    fecha: fecha || '',
                                    hora: hora || '',
                                    estatus: st.slice(0, 160),
                                    ubicacion: String(ubicacion || '').replace(/\s+/g, ' ').trim().slice(0, 100)
                                });
                            }
                        };
                        document.querySelectorAll('table tr').forEach(tr => {
                            const tds = Array.from(tr.querySelectorAll('td')).map(td => td.innerText.trim()).filter(Boolean);
                            if (tds.length >= 2) {
                                const f = tds.find(v => /\d{1,4}[\/\-]\d{1,2}[\/\-]\d{2,4}/.test(v)) || '';
                                const h = tds.find(v => /\d{1,2}:\d{2}/.test(v)) || '';
                                const e = tds.find(v => v !== f && v !== h) || tds[0];
                                const u = tds.find(v => v !== f && v !== h && v !== e) || '';
                                agregar(f, h, e, u);
                            }
                        });
                        if (movimientos.length === 0) {
                            document.querySelectorAll('.step, .linha_status, .yqcr-ps, [class*="timeline"] li, [class*="event"], [class*="checkpoint"], [class*="shipment"] li, .thPanalAction li').forEach(node => {
                                const raw = (node.innerText || '').trim();
                                if (raw.length < 10 || raw.length > 420) return;
                                const mF = raw.match(/(\d{1,4}[\/\-]\d{1,2}[\/\-]\d{2,4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/);
                                const mH = raw.match(/(\d{1,2}:\d{2}(?:\s*(?:AM|PM))?)/i);
                                const lines = raw.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
                                agregar(mF ? mF[1] : '', mH ? mH[1] : '', lines[0] || raw, lines[1] || '');
                            });
                        }
                    }
                    return { texto, movimientos };
                } catch (e) {
                    return { texto: document.body ? document.body.innerText : '', movimientos: [] };
                }
            },
            args: [carrier.resultSelector || 'body', carrier.categoria === 'INTERNACIONAL']
        });

        const resDom = (injection && injection[0] && injection[0].result) ? injection[0].result : { texto: '', movimientos: [] };
        return {
            exito: true,
            texto: resDom.texto || '',
            historialMovimientos: resDom.movimientos || [],
            url
        };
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

        // Desglosar guías nacionales Y pedidos con importación internacional activa (trackingInternacionalInterno & !importacionCompletada)
        const listaTareas = [];
        for (const ped of pedidos) {
            const estadoGlobal = (ped.estado || '').toLowerCase().trim();
            if (['entregado', 'anulado', 'cancelado', 'devuelto'].includes(estadoGlobal)) {
                continue;
            }

            const trackPrivIntl = String(ped.trackingInternacionalInterno || '').trim();
            if (trackPrivIntl && ped.importacionCompletada !== true) {
                const courierIntlHint = String(ped.courierInternacionalInterno || '').trim();
                const carrierIntl = detectarCarrierInternacional(trackPrivIntl, courierIntlHint);
                listaTareas.push({
                    pedido: ped,
                    esImportacionPrivada: true,
                    carrierOverride: carrierIntl,
                    guia: {
                        numero: trackPrivIntl,
                        agencia: courierIntlHint || carrierIntl.nombre,
                        tipoTramo: 'IMPORTACION',
                        estadoRastreo: 'EN_TRANSITO'
                    },
                    guiaIndex: -1,
                    totalGuiasPedido: 1
                });
            }

            let guias = Array.isArray(ped.guiasEnvio) && ped.guiasEnvio.length > 0 ? ped.guiasEnvio : [];
            // Leer ÚNICAMENTE tracking o ultimaGuiaAsignada de encomienda nacional. NUNCA trackingMotorizado.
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
                const esMismaQuePriv = trackPrivIntl && String(g.numero || '').trim().toLowerCase() === trackPrivIntl.toLowerCase();

                // Descartar duplicado internacional, ya entregadas, códigos MOTJ/MOT y motorizados
                if (!esMismaQuePriv && estatus !== ESTADOS_ESTANDAR.ENTREGADO && esGuiaValidaParaRastreo(g.numero, agenciaTexto)) {
                    listaTareas.push({
                        pedido: ped,
                        esImportacionPrivada: g.tipoTramo === 'IMPORTACION',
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
            const carrier = tarea.carrierOverride || (tarea.esImportacionPrivada ? detectarCarrierInternacional(numGuia, rawAgencia) : detectarCarrier(rawAgencia));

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

            const esImportTask = Boolean(tarea.esImportacionPrivada || tarea.guia.tipoTramo === 'IMPORTACION' || carrier?.categoria === 'INTERNACIONAL');
            const itemHistorial = {
                numero: numGuia,
                agencia: nombreCarrier,
                tipoTramo: esImportTask ? 'IMPORTACION' : 'ENTREGA_CLIENTE',
                esImportacionPrivada: esImportTask,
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

            const { numCorrelativo, codigoFBP } = obtenerCorrelativoPedidoExt(tarea.pedido, _todosPedidosCacheExt);

            // 3. Regla de Cierre Diferenciada: Tracking Internacional Privado (trackingInternacionalInterno) vs Entrega Nacional
            if (tarea.esImportacionPrivada) {
                const sanRes = sanitizarEventosInternacionales(
                    resultadoPortal?.historialMovimientos || [],
                    nombreCarrier,
                    resultadoPortal?.texto || '',
                    numGuia,
                    tarea.pedido.paisOrigenInternacional || 'Origen Internacional'
                );
                const prevIntlEv = Array.isArray(tarea.pedido.eventosInternacionales) && tarea.pedido.eventosInternacionales.length > 0
                    ? tarea.pedido.eventosInternacionales
                    : (Array.isArray(tarea.pedido.tramoInternacionalEventos) ? tarea.pedido.tramoInternacionalEventos : []);

                const mergedIntl = [];
                const seenIntl = new Set();
                [...prevIntlEv, ...sanRes.eventos].forEach(ev => {
                    const k = `${String(ev.fecha || '').toUpperCase()}|${String(ev.estatus || '').toUpperCase()}`;
                    if (!seenIntl.has(k)) {
                        seenIntl.add(k);
                        mergedIntl.push({ ...ev, tramo: 'internacional', paso: mergedIntl.length + 1, oficina: 'Logística Internacional F&B Parts' });
                    }
                });

                const camposIntlUpd = {
                    numeroPedido: numCorrelativo,
                    codigoGuiaPublica: codigoFBP,
                    paisOrigenInternacional: sanRes.paisOrigen || tarea.pedido.paisOrigenInternacional || 'Origen Internacional',
                    ultimaRevisionRastreo: new Date().toISOString()
                };
                const pathsIntl = ['numeroPedido', 'codigoGuiaPublica', 'paisOrigenInternacional', 'ultimaRevisionRastreo'];

                // Si el courier mundial marcó Delivered / Entregado: marcar importacionCompletada y NUNCA cerrar como Entregado
                if (normalizado.estado === ESTADOS_ESTANDAR.ENTREGADO) {
                    const hitoFinal = {
                        paso: mergedIntl.length + 1,
                        tramo: 'internacional',
                        fecha: new Date().toLocaleDateString('es-VE'),
                        hora: '',
                        ubicacion: 'Caracas, Venezuela',
                        estatus: 'Recibido en Centro Logístico F&B Parts — Caracas (Listo para despacho nacional)',
                        oficina: 'Logística Internacional F&B Parts'
                    };
                    if (!mergedIntl.some(e => (e.estatus || '').toLowerCase().includes('centro logístico'))) {
                        mergedIntl.push(hitoFinal);
                    }
                    camposIntlUpd.importacionCompletada = true;
                    pathsIntl.push('importacionCompletada');

                    const estActualLow = (tarea.pedido.estado || '').toLowerCase();
                    if (!['despachado', 'entregado', 'en casillero / listo para despacho'].includes(estActualLow)) {
                        camposIntlUpd.estado = 'En Casillero / Listo para Despacho';
                        pathsIntl.push('estado');
                    }

                    try {
                        chrome.notifications.create({
                            type: 'basic',
                            iconUrl: 'icons/icon-128.png',
                            title: `📦 Importación recibida para Pedido #${numCorrelativo}`,
                            message: `📦 Importación recibida para Pedido #${numCorrelativo} — Listo para asignar guía nacional (${tarea.pedido.cliente || 'Cliente'}).`,
                            priority: 2
                        });
                    } catch (eNotif) {}
                }

                if (mergedIntl.length > 0) {
                    camposIntlUpd.eventosInternacionales = mergedIntl;
                    camposIntlUpd.tramoInternacionalEventos = mergedIntl;
                    pathsIntl.push('eventosInternacionales', 'tramoInternacionalEventos');
                }

                await actualizarPedidoFirestore(tarea.pedido.id, camposIntlUpd, pathsIntl);
                Object.assign(tarea.pedido, camposIntlUpd);

                const tieneGuiaNac = Boolean(String(tarea.pedido.tracking || '').trim()) || (Array.isArray(tarea.pedido.guiasEnvio) && tarea.pedido.guiasEnvio.some(g => g.tipoTramo !== 'IMPORTACION'));
                if (!tieneGuiaNac) {
                    await sincronizarTrackingPublico({
                        codigoGuia: codigoFBP,
                        codigoGuiaPublica: codigoFBP,
                        numeroPedido: numCorrelativo,
                        pedido: tarea.pedido,
                        carrier,
                        normalizado,
                        datosEstructurados: {
                            esImportacionSinGuiaNac: true,
                            estadoEstandar: normalizado.estado,
                            historialMovimientos: mergedIntl
                        }
                    });
                }
            } else {
                const todasGuias = tarea.pedido.guiasEnvio || [tarea.guia];
                const camposActualizar = {
                    numeroPedido: numCorrelativo,
                    codigoGuiaPublica: codigoFBP,
                    guiasEnvio: todasGuias,
                    ultimaRevisionRastreo: new Date().toISOString()
                };
                const fieldPaths = ['numeroPedido', 'codigoGuiaPublica', 'guiasEnvio', 'ultimaRevisionRastreo'];

                const estadoActualPedido = (tarea.pedido.estado || '').toLowerCase();

                if (tarea.guia.tipoTramo === 'IMPORTACION' && normalizado.estado === ESTADOS_ESTANDAR.ENTREGADO) {
                    tarea.guia.recibidaImportacion = true;
                }

                const guiasImportacion = todasGuias.filter(g => g.tipoTramo === 'IMPORTACION');
                const guiasEntregaCliente = todasGuias.filter(g => g.tipoTramo !== 'IMPORTACION');

                if (guiasImportacion.length > 0) {
                    const todasImportacionesEntregadas = guiasImportacion.every(g => (g.estadoRastreo || '').toUpperCase() === ESTADOS_ESTANDAR.ENTREGADO);
                    if (todasImportacionesEntregadas && !['en casillero / listo para despacho', 'despachado', 'entregado'].includes(estadoActualPedido)) {
                        camposActualizar.estado = 'En Casillero / Listo para Despacho';
                        fieldPaths.push('estado');

                        try {
                            chrome.notifications.create({
                                type: 'basic',
                                iconUrl: 'icons/icon-128.png',
                                title: `📦 Importación recibida para Pedido #${numCorrelativo}`,
                                message: `📦 Importación recibida para Pedido #${numCorrelativo} — Listo para asignar guía nacional (${tarea.pedido.cliente || 'Cliente'}).`,
                                priority: 2
                            });
                        } catch (eNotif) {}
                    }
                }

                // Regla B: Solo marcar como 'Entregado' si el 100% de las guías nacionales están entregadas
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
                                message: `El pedido #${numCorrelativo} de ${tarea.pedido.cliente || 'Cliente'} (${todasGuias.length} bulto/s) ha sido confirmado como ENTREGADO en destino.`,
                                priority: 2
                            });
                        } catch (eNotif) {}
                    }
                }

                await actualizarPedidoFirestore(tarea.pedido.id, camposActualizar, fieldPaths);

                await sincronizarTrackingPublico({
                    codigoGuia: numGuia,
                    codigoGuiaPublica: codigoFBP,
                    numeroPedido: numCorrelativo,
                    pedido: tarea.pedido,
                    carrier,
                    normalizado,
                    datosEstructurados: resultadoPortal?.datosTealca || resultadoPortal?.datosZoom || (resultadoPortal?.historialMovimientos?.length ? { historialMovimientos: resultadoPortal.historialMovimientos } : null)
                });
            }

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
        const esUrlIntl = /(dhl\.com|ups\.com|usps\.com|fedex\.com|correios\.com\.br|17track\.net)/i.test(String(url || ''));
        const carrier = (esUrlIntl || /\b(dhl|ups|usps|fedex|correios|17track|importaci)/i.test(String(agencia || '')))
            ? detectarCarrierInternacional(guia, agencia)
            : detectarCarrier(agencia);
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
                const carrier = /\b(dhl|ups|usps|fedex|correios|17track|importaci)/i.test(String(agencia || ''))
                    ? detectarCarrierInternacional(guia, agencia)
                    : detectarCarrier(agencia);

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
                    const { numCorrelativo, codigoFBP } = obtenerCorrelativoPedidoExt(ped, _todosPedidosCacheExt);
                    const esIntlPrivAsist = (carrier?.categoria === 'INTERNACIONAL') || (ped.trackingInternacionalInterno && String(guia || '').trim().toLowerCase() === String(ped.trackingInternacionalInterno).trim().toLowerCase());

                    if (esIntlPrivAsist) {
                        const sanAsist = sanitizarEventosInternacionales(
                            datosEstructurados?.historialMovimientos || [],
                            carrier?.nombre || agencia,
                            textoExtraido || '',
                            guia,
                            ped.paisOrigenInternacional || 'Origen Internacional'
                        );
                        const prevEv = Array.isArray(ped.eventosInternacionales) && ped.eventosInternacionales.length > 0
                            ? ped.eventosInternacionales
                            : (Array.isArray(ped.tramoInternacionalEventos) ? ped.tramoInternacionalEventos : []);
                        const mergedAsist = [...prevEv];
                        sanAsist.eventos.forEach(ev => {
                            if (!mergedAsist.some(x => String(x.estatus || '').toUpperCase() === String(ev.estatus || '').toUpperCase() && String(x.fecha || '') === String(ev.fecha || ''))) {
                                mergedAsist.push({ ...ev, tramo: 'internacional', paso: mergedAsist.length + 1, oficina: 'Logística Internacional F&B Parts' });
                            }
                        });

                        const camposAsist = {
                            numeroPedido: numCorrelativo,
                            codigoGuiaPublica: codigoFBP,
                            paisOrigenInternacional: sanAsist.paisOrigen || ped.paisOrigenInternacional || 'Origen Internacional',
                            eventosInternacionales: mergedAsist,
                            tramoInternacionalEventos: mergedAsist,
                            ultimaRevisionRastreo: new Date().toISOString()
                        };
                        const pathsAsist = ['numeroPedido', 'codigoGuiaPublica', 'paisOrigenInternacional', 'eventosInternacionales', 'tramoInternacionalEventos', 'ultimaRevisionRastreo'];

                        if (normalizado.estado === ESTADOS_ESTANDAR.ENTREGADO) {
                            camposAsist.importacionCompletada = true;
                            pathsAsist.push('importacionCompletada');
                            const estadoActLow = (ped.estado || '').toLowerCase();
                            if (!['despachado', 'entregado', 'en casillero / listo para despacho'].includes(estadoActLow)) {
                                camposAsist.estado = 'En Casillero / Listo para Despacho';
                                pathsAsist.push('estado');
                                pedidoEnCasillero = true;
                            }
                            try {
                                chrome.notifications.create({
                                    type: 'basic',
                                    iconUrl: 'icons/icon-128.png',
                                    title: `📦 Importación recibida para Pedido #${numCorrelativo}`,
                                    message: `📦 Importación recibida para Pedido #${numCorrelativo} — Listo para asignar guía nacional (${ped.cliente || 'Cliente'}).`,
                                    priority: 2
                                });
                            } catch (eN) {}
                        }

                        await actualizarPedidoFirestore(ped.id, camposAsist, pathsAsist);
                        Object.assign(ped, camposAsist);

                        const tieneNacAsist = Boolean(String(ped.tracking || '').trim()) || (Array.isArray(ped.guiasEnvio) && ped.guiasEnvio.some(g => g.tipoTramo !== 'IMPORTACION'));
                        if (!tieneNacAsist) {
                            await sincronizarTrackingPublico({
                                codigoGuia: codigoFBP,
                                codigoGuiaPublica: codigoFBP,
                                numeroPedido: numCorrelativo,
                                pedido: ped,
                                carrier,
                                normalizado,
                                datosEstructurados: {
                                    esImportacionSinGuiaNac: true,
                                    estadoEstandar: normalizado.estado,
                                    historialMovimientos: mergedAsist
                                }
                            });
                        }
                    } else {
                        let guias = Array.isArray(ped.guiasEnvio) && ped.guiasEnvio.length > 0 ? ped.guiasEnvio : [];
                        const rawTrack = ped.tracking || ped.trackingMotorizado || ped.ultimaGuiaAsignada;
                        if (rawTrack && guias.length === 0) {
                            const trackings = rawTrack.split(/[,;/]+/).map(s => s.trim()).filter(Boolean);
                            guias = trackings.map(num => ({
                                numero: num,
                                agencia: ped.agenciaEnvio || ped.envio || carrier.nombre,
                                estadoRastreo: 'EN_TRANSITO',
                                destinatario: ped.cliente || '',
                                tipoTramo: 'ENTREGA_CLIENTE'
                            }));
                        }

                        let guiaEncontrada = guias.find(g => (g.numero || '').toLowerCase() === (guia || '').toLowerCase());
                        if (!guiaEncontrada) {
                            guiaEncontrada = {
                                numero: guia,
                                agencia: carrier.nombre,
                                estadoRastreo: normalizado.estado,
                                tipoTramo: 'ENTREGA_CLIENTE',
                                destinatario: ped.cliente || ''
                            };
                            guias.push(guiaEncontrada);
                        }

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

                        const camposActualizar = {
                            numeroPedido: numCorrelativo,
                            codigoGuiaPublica: codigoFBP,
                            guiasEnvio: guias,
                            ultimaRevisionRastreo: new Date().toISOString()
                        };
                        const fieldPaths = ['numeroPedido', 'codigoGuiaPublica', 'guiasEnvio', 'ultimaRevisionRastreo'];

                        const estadoActualPedido = (ped.estado || '').toLowerCase();
                        const guiasEntregaCliente = guias.filter(g => g.tipoTramo !== 'IMPORTACION');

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
                                        message: `El pedido #${numCorrelativo} de ${ped.cliente || 'Cliente'} (${guias.length} bulto/s) ha sido confirmado como ENTREGADO en destino.`,
                                        priority: 2
                                    });
                                } catch (eN) {}
                            }
                        }

                        await actualizarPedidoFirestore(ped.id, camposActualizar, fieldPaths);

                        await sincronizarTrackingPublico({
                            codigoGuia: guia,
                            codigoGuiaPublica: codigoFBP,
                            numeroPedido: numCorrelativo,
                            pedido: ped,
                            carrier,
                            normalizado,
                            datosEstructurados
                        });
                    }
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
