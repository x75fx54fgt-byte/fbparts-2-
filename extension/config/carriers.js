/**
 * =========================================================================
 * 📦 CONFIGURACIÓN DE AGENCIAS DE TRANSPORTE Y RASTREO PÚBLICO
 * INVERSIONES FB PARTS - RASTREADOR CHROME EXTENSION (MV3)
 * =========================================================================
 * 
 * Agencias soportadas:
 *  Nacionales:
 *    1. Handling (Principal)
 *    2. Intercargo
 *    3. RLU Cargo
 *    4. Grupo Zoom
 *    5. Tealca
 *    6. MRW
 *  Internacionales / Mundiales (tipoTramo: "IMPORTACION"):
 *    7. UPS (United Parcel Service)
 *    8. DHL Express / eCommerce
 *    9. USPS (United States Postal Service)
 *   10. FedEx
 *   11. Correios Brasil / Postal Internacional
 *   12. Universal 17TRACK (Respaldo multi-courier global)
 */

export const ESTADOS_ESTANDAR = {
    ENTREGADO: 'ENTREGADO',
    LISTO_RETIRO: 'LISTO_RETIRO',
    EN_TRANSITO: 'EN_TRANSITO',
    EN_ORIGEN: 'EN_ORIGEN',
    NOVEDAD: 'NOVEDAD',
    VERIFICAR_MANUAL: 'VERIFICAR_MANUAL'
};

export const CARRIERS_CONFIG = {
    // --- Agencias Nacionales ---
    handling: {
        id: 'handling',
        nombre: 'Handling (Principal)',
        categoria: 'NACIONAL',
        color: '#385723',
        alias: ['handling', 'grupo handling', 'handling logistic', 'handling express'],
        urlTemplate: 'https://grupohandling.com/',
        modo: 'tab',
        waitMs: 2500,
        inputSelector: "input[name*='guia' i], input#guia, input[placeholder*='guia' i]",
        submitSelector: "button[type='submit'], .btn-rastreo, #btn_buscar, input[type='submit']",
        resultSelector: ".tracking-result, #resultado-rastreo, .timeline, body"
    },
    intercargo: {
        id: 'intercargo',
        nombre: 'Intercargo',
        categoria: 'NACIONAL',
        color: '#1d4ed8',
        alias: ['intercargo', 'inter cargo', 'inter-cargo'],
        urlTemplate: 'https://intercargo.com.ve/rastreo?guia={GUIA}',
        modo: 'tab',
        waitMs: 2500,
        inputSelector: "input[name='tracking'], input#tracking, input[placeholder*='guia' i]",
        submitSelector: "button[type='submit'], input[type='submit']",
        resultSelector: ".tracking-info, #resultado, body"
    },
    rlu: {
        id: 'rlu',
        nombre: 'RLU Cargo',
        categoria: 'NACIONAL',
        color: '#b45309',
        alias: ['rlu', 'rlu cargo', 'rlucargo'],
        urlTemplate: 'https://rlucargo.com/rastreo?guia={GUIA}',
        modo: 'tab',
        waitMs: 2500,
        inputSelector: "input[name='guia'], input#guia",
        submitSelector: "button[type='submit'], .btn-buscar",
        resultSelector: "#timeline, .rastreo-box, body"
    },
    zoom: {
        id: 'zoom',
        nombre: 'Grupo Zoom',
        categoria: 'NACIONAL',
        color: '#ea580c',
        alias: ['zoom', 'grupo zoom', 'zoom envios', 'zoomtrack'],
        urlTemplate: 'https://zoom.red/tracking-de-envios-personas/?nro-guia={GUIA}&tipo-consulta=1',
        modo: 'fetch',
        waitMs: 2500,
        resultSelector: ".elementor-widget-container, .tracking-result, body"
    },
    tealca: {
        id: 'tealca',
        nombre: 'Tealca',
        categoria: 'NACIONAL',
        color: '#059669',
        alias: ['tealca', 'tealca envios', 'encomienda tealca'],
        urlTemplate: 'https://www.tealca.com/rastrear-envio/',
        modo: 'tab',
        waitMs: 3000,
        inputSelector: "#inputSearchTraking, #busqueda, input[name='numberTracking'], input#numero_guia",
        submitSelector: "#submitSearchTraking, input[type='submit'], button[type='submit'], #btnRastrear",
        resultSelector: "#resultDataTraking, .tracking-table, .resultado_busqueda, body"
    },
    mrw: {
        id: 'mrw',
        nombre: 'MRW',
        categoria: 'NACIONAL',
        color: '#dc2626',
        alias: ['mrw', 'mrw venezuela', 'encomienda mrw'],
        urlTemplate: 'https://www.mrwve.com/rastreo?guia={GUIA}',
        modo: 'tab',
        waitMs: 2500,
        inputSelector: "input[name='numero'], input#guia, input#numero",
        submitSelector: "button[type='submit'], #btnBuscar, input[type='submit']",
        resultSelector: ".resultado-envio, #detalle-guia, body"
    },

    liberty: {
        id: 'liberty',
        nombre: 'Liberty Express',
        categoria: 'NACIONAL',
        tipoTramo: 'ENTREGA_CLIENTE',
        color: '#0369a1',
        alias: ['liberty', 'liberty express'],
        urlTemplate: 'https://www.libertyexpress.com/venezuela/rastreo/?guia={GUIA}',
        modo: 'tab',
        waitMs: 2500,
        inputSelector: "input[name*='guia' i], input#guia, input[type='text']",
        submitSelector: "button[type='submit'], input[type='submit']",
        resultSelector: ".tracking-result, #resultado, main, body"
    },

    // --- Agencias Internacionales / Mundiales ---
    ups: {
        id: 'ups',
        nombre: 'UPS (Internacional / Amazon)',
        categoria: 'INTERNACIONAL',
        tipoTramo: 'IMPORTACION',
        color: '#351c15',
        alias: ['ups', 'united parcel service', 'ups tracking'],
        urlTemplate: 'https://www.ups.com/track?loc=es_US&tracknum={GUIA}',
        modo: 'tab',
        waitMs: 3800,
        inputSelector: "input#stApp_trackingNumber, input#trackNums",
        submitSelector: "button#stApp_btnTrack, button#trackBtn",
        resultSelector: "#stApp_trackingNumber, #st_App_Track_Details, .ups-card, main, body"
    },
    dhl: {
        id: 'dhl',
        nombre: 'DHL Express / eCommerce',
        categoria: 'INTERNACIONAL',
        tipoTramo: 'IMPORTACION',
        color: '#d40511',
        alias: ['dhl', 'dhl express', 'dhl ecommerce', 'dhl tracking'],
        urlTemplate: 'https://www.dhl.com/es-es/home/seguimiento.html?tracking-id={GUIA}&submit=1',
        modo: 'tab',
        waitMs: 4000,
        inputSelector: "input#c-tracking-input, input[name='tracking-id']",
        submitSelector: "button.c-tracking-input__btn, button[type='submit']",
        resultSelector: ".c-tracking-result, .c-tracking-result--wrapper, main, body"
    },
    usps: {
        id: 'usps',
        nombre: 'USPS (USA)',
        categoria: 'INTERNACIONAL',
        tipoTramo: 'IMPORTACION',
        color: '#1d4ed8',
        alias: ['usps', 'united states postal service', 'postal usa'],
        urlTemplate: 'https://tools.usps.com/go/TrackConfirmAction?tLabels={GUIA}',
        modo: 'tab',
        waitMs: 3800,
        inputSelector: "#tracking-input, input[name='tLabels']",
        submitSelector: ".tracking-btn, button[type='submit']",
        resultSelector: ".tracking_summary, .track-bar-container, #trackingHistory_0, .thPanalAction, main, body"
    },
    fedex: {
        id: 'fedex',
        nombre: 'FedEx Global',
        categoria: 'INTERNACIONAL',
        tipoTramo: 'IMPORTACION',
        color: '#4d148c',
        alias: ['fedex', 'federal express', 'fedex tracking'],
        urlTemplate: 'https://www.fedex.com/fedextrack/?trknbr={GUIA}',
        modo: 'tab',
        waitMs: 4200,
        inputSelector: "input[name='trackingnumber'], input#trackingNumber",
        submitSelector: "#btnSingleTrack, button[type='submit']",
        resultSelector: "fdx-tracking-details, .tracking-details, .travel-history, main, body"
    },
    correios: {
        id: 'correios',
        nombre: 'Correios Brasil / Postal',
        categoria: 'INTERNACIONAL',
        tipoTramo: 'IMPORTACION',
        color: '#ca8a04',
        alias: ['correios', 'correios brasil', 'correios do brasil', 'sedex', 'pac'],
        urlTemplate: 'https://rastreamento.correios.com.br/app/index.php?objeto={GUIA}',
        modo: 'tab',
        waitMs: 3800,
        inputSelector: "#objeto, input[name='objeto']",
        submitSelector: "#b-pesquisar, button[type='submit']",
        resultSelector: "#ver-mais-timeline, .linha_status, .step, #resultado, main, body"
    },
    universal17track: {
        id: 'universal17track',
        nombre: 'Global Multi-Courier (17TRACK)',
        categoria: 'INTERNACIONAL',
        tipoTramo: 'IMPORTACION',
        color: '#0f766e',
        alias: ['17track', 'jadlog', 'cainiao', 'yanwen', 'sf express', 'blue express', 'latam cargo', 'royal mail', 'dpd', 'gls', 'tnt', 'aramex', 'internacional'],
        urlTemplate: 'https://t.17track.net/es#nums={GUIA}',
        modo: 'tab',
        waitMs: 4500,
        inputSelector: "textarea, input[type='text']",
        submitSelector: "button[type='submit'], .yqcr-btn",
        resultSelector: ".yqcr-ps, .yqcr-track-info, .tracklist-item, main, body"
    }
};

/**
 * Detección inteligente de courier internacional a partir del número de guía y texto opcional
 */
export function detectarCarrierInternacional(guia = '', courierHint = '') {
    const g = String(guia || '').trim().toUpperCase();
    const h = String(courierHint || '').toLowerCase().trim();

    if (h.includes('ups') || h.includes('united parcel')) return CARRIERS_CONFIG.ups;
    if (h.includes('dhl')) return CARRIERS_CONFIG.dhl;
    if (h.includes('usps') || h.includes('united states postal')) return CARRIERS_CONFIG.usps;
    if (h.includes('fedex') || h.includes('federal express')) return CARRIERS_CONFIG.fedex;
    if (h.includes('correios') || h.includes('sedex')) return CARRIERS_CONFIG.correios;
    if (h && ['jadlog', 'cainiao', 'yanwen', 'sf express', 'dpd', 'gls', 'tnt', 'aramex', 'blue express'].some(k => h.includes(k))) {
        return CARRIERS_CONFIG.universal17track;
    }

    // Auto-detección por patrón oficial de guía
    if (/^1Z[0-9A-Z]{16}$/.test(g)) return CARRIERS_CONFIG.ups;
    if (/^[A-Z]{2}\d{9}BR$/.test(g)) return CARRIERS_CONFIG.correios;
    if (/^(EC|EA|EB|ED|EE|EJ|EL|EM|CP|RA|RB|RC|RR|LZ)[A-Z0-9]?\d{8,9}US$/.test(g) || /^[A-Z]{2}\d{9}US$/.test(g)) return CARRIERS_CONFIG.usps;
    if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(g)) return CARRIERS_CONFIG.universal17track;
    if (/^(94|93|92|95|82)\d{18,22}$/.test(g) || /^\d{20,22}$/.test(g)) return CARRIERS_CONFIG.usps;
    if (/^(\d{12}|\d{15})$/.test(g)) return CARRIERS_CONFIG.fedex;
    if (/^\d{10}$/.test(g) || /^(JJD|GM|LX)[A-Z0-9]{6,}$/.test(g)) return CARRIERS_CONFIG.dhl;

    return CARRIERS_CONFIG.universal17track;
}

/**
 * Detecta qué transportista corresponde a partir del nombre o texto de envío
 */
export function detectarCarrier(textoAgencia) {
    if (!textoAgencia) return CARRIERS_CONFIG.handling;
    const str = textoAgencia.toString().toLowerCase().trim();

    // 1. Mapeos normalizados directos y comunes
    if (str.includes('zoom') || str === 'grupo zoom') return CARRIERS_CONFIG.zoom;
    if (str.includes('rlu') || str === 'rlu cargo' || str === 'rlucargo') return CARRIERS_CONFIG.rlu;
    if (str.includes('intercargo') || str.includes('inter cargo')) return CARRIERS_CONFIG.intercargo;
    if (str.includes('tealca')) return CARRIERS_CONFIG.tealca;
    if (str.includes('mrw')) return CARRIERS_CONFIG.mrw;
    if (str.includes('handling')) return CARRIERS_CONFIG.handling;
    if (str.includes('liberty')) return CARRIERS_CONFIG.liberty;
    if (str.includes('ups') || str === 'united parcel service') return CARRIERS_CONFIG.ups;
    if (str.includes('dhl') || str === 'dhl express') return CARRIERS_CONFIG.dhl;
    if (str.includes('usps')) return CARRIERS_CONFIG.usps;
    if (str.includes('fedex')) return CARRIERS_CONFIG.fedex;
    if (str.includes('correios') || str.includes('sedex')) return CARRIERS_CONFIG.correios;
    if (str.includes('17track') || str.includes('jadlog') || str.includes('cainiao') || str.includes('yanwen')) return CARRIERS_CONFIG.universal17track;

    // 2. Búsqueda en alias configurados
    for (const carrier of Object.values(CARRIERS_CONFIG)) {
        if (carrier.alias.some(alias => str.includes(alias) || alias.includes(str))) {
            return carrier;
        }
    }

    // 3. Si contiene motorizado o delivery local, no es encomienda pública
    if (str.includes('motorizado') || str.includes('delivery') || str.includes('retiro') || str.includes('local')) {
        return null;
    }

    // Por defecto Handling (agencia principal de envíos)
    return CARRIERS_CONFIG.handling;
}

/**
 * Construye la URL de rastreo público para una guía específica
 */
export function construirUrlRastreo(carrier, numeroGuia) {
    if (!carrier || !carrier.urlTemplate) return '';
    const cleanGuia = encodeURIComponent((numeroGuia || '').toString().trim());
    if (carrier.urlTemplate.includes('{GUIA}')) {
        return carrier.urlTemplate.replace('{GUIA}', cleanGuia);
    }
    return carrier.urlTemplate;
}

/**
 * Patrones de expresiones regulares y palabras clave bilingües (Inglés + Español)
 * Orden de evaluación estricto: ENTREGADO -> NOVEDAD -> LISTO_RETIRO -> EN_TRANSITO
 */
const PATRONES_ESTATUS = {
    ENTREGADO: [
        // Español: Prioridad máxima de entrega definitiva
        /\b(entregad[oa]\s+al\s+cliente|retirad[oa]\s+por\s+destinatario|entregad[oa]s?|recibid[oa]s?\s+conforme|retirad[oa]s?\s+por|entregado\s+en\s+destino|finalizad[oa]s?|entregado\s+a\s+cliente|despacho\s+finalizado|entrega\s+efectuada|entregada\s+en\s+oficina|entregado\s+en\s+agencia)\b/i,
        /\b(recibido\s+por\s*:\s*[a-zA-Z\s]+|entregada\s+satisfactoriamente|firma\s+digital)\b/i,
        // Inglés (UPS / DHL / USPS / FedEx / Amazon)
        /\b(delivered\s+to\s+customer|delivered|signed\s+by|left\s+at\s+dock|left\s+at\s+front\s+door|proof\s+of\s+delivery|delivered\s+to|left\s+with|received\s+by|delivery\s+completed|your\s+item\s+was\s+delivered)\b/i,
        // Portugués (Correios Brasil / Jadlog)
        /\b(objeto\s+entregue\s+ao\s+destinat[aá]rio|entrega\s+efetuada|entregue\s+ao\s+destinat[aá]rio|entregue\b)\b/i
    ],
    NOVEDAD: [
        // Español
        /\b(devuelt[oa]s?|devoluci[oó]n|retenid[oa]s?|direcci[oó]n\s+incorrecta|siniestro|extrav[ií]o|no\s+localizad[oa]|rechazad[oa]|demorado\s+por\s+fuerza\s+mayor|da[ñn]ad[oa]|aver[ií]a|problema\s+con\s+direcci[oó]n)\b/i,
        // Inglés / Portugués
        /\b(exception|delay|action\s+required|on\s+hold|clearance\s+delay|delivery\s+attempted|returned\s+to\s+sender|address\s+correction\s+needed|operational\s+delay|weather\s+delay|objeto\s+devolvido|extraviado)\b/i
    ],
    LISTO_RETIRO: [
        // Español (Solo si NO está entregado ni tiene novedad)
        /\b(disponible\s+para\s+(el\s+)?retiro|en\s+taquilla|en\s+oficina\s+destino|en\s+ciudad\s+destino|esperando\s+por\s+cliente|lista\s+para\s+entrega|disponible\s+en\s+taquilla|por\s+retirar|en\s+agencia\s+destino|en\s+almac[eé]n\s+destino)\b/i,
        /\b(lleg[oó]\s+a\s+destino|arribo\s+a\s+agencia)\b/i,
        // Inglés / Portugués
        /\b(ready\s+for\s+pick-?up|available\s+for\s+pick-?up|held\s+for\s+pick-?up|at\s+customer\s+service\s+point|ready\s+at\s+access\s+point|aguardando\s+retirada)\b/i
    ],
    EN_TRANSITO: [
        // Español
        /\b(en\s+camino|en\s+tr[aá]nsito|despachad[oa]|centro\s+de\s+distribuci[oó]n|centro\s+de\s+acopio|en\s+viaje|recibid[oa]\s+en\s+origen|embarcad[oa]|traslado\s+entre\s+agencias|recepci[oó]n\s+en\s+oficina|procesando\s+en\s+origen|en\s+aduana|nacionalizaci[oó]n|en\s+ruta|veh[ií]culo\s+en\s+ruta)\b/i,
        /\b(salida\s+de\s+origen)\b/i,
        // Inglés / Portugués
        /\b(in\s+transit|on\s+the\s+way|arrived\s+at\s+facility|departed\s+facility|customs\s+clearance|cleared\s+customs|processing\s+at\s+facility|out\s+for\s+delivery|shipment\s+picked\s+up|order\s+processed|objeto\s+postado|em\s+tr[aâ]nsito|objeto\s+encaminhado|saiu\s+para\s+entrega|fiscaliza[cç][aã]o\s+aduaneira)\b/i
    ],
    CAPTCHA_O_BLOQUEO: [
        /\b(captcha|recaptcha|hcaptcha|turnstile|cloudflare|akamai|verificaci[oó]n\s+humana|comprobar\s+que\s+eres\s+humano|security\s+check|bot\s+detection)\b/i,
        /\b(acceso\s+denegado|bloqueo\s+temporal|demasiadas\s+solicitudes|429\s+too\s+many|403\s+forbidden|access\s+denied)\b/i
    ],
    NO_REGISTRADO: [
        /\b(gu[ií]a\s+no\s+encontrada|no\s+existe\s+informaci[oó]n|sin\s+registro|n[uú]mero\s+de\s+gu[ií]a\s+inv[aá]lido|no\s+se\s+encontraron\s+datos|tracking\s+number\s+not\s+found|invalid\s+tracking\s+number)\b/i
    ]
};

/**
 * Normaliza el texto extraído del portal de rastreo en uno de los 5 estados estándar
 * Resuelve falsos positivos evaluando siempre en orden de precedencia:
 * 1. ENTREGADO -> 2. NOVEDAD -> 3. LISTO_RETIRO -> 4. EN_TRANSITO
 */
export function normalizarEstatus(textoExtraido) {
    if (!textoExtraido || typeof textoExtraido !== 'string') {
        return {
            estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
            resumen: 'Sin respuesta o respuesta vacía del portal',
            requiereCaptcha: false,
            confianza: 'baja'
        };
    }

    const limpio = textoExtraido.replace(/\s+/g, ' ').trim();

    // 1. PRIORIDAD MÁXIMA: ENTREGADO
    // Si la pantalla dice "ENTREGADO AL CLIENTE" o "ENTREGADO", aunque más abajo conserve
    // "DISPONIBLE PARA EL RETIRO EN TAQUILLA" del historial previo, SIEMPRE debe ser ENTREGADO.
    for (const rx of PATRONES_ESTATUS.ENTREGADO) {
        if (rx.test(limpio)) {
            const match = limpio.match(rx);
            return {
                estado: ESTADOS_ESTANDAR.ENTREGADO,
                resumen: `Entregado confirmado (${match ? match[0] : 'Conforme'})`,
                requiereCaptcha: false,
                confianza: 'alta'
            };
        }
    }

    // 2. SEGUNDA PRIORIDAD: NOVEDAD (Retenido, Devuelto, Dirección Incorrecta, Exception)
    for (const rx of PATRONES_ESTATUS.NOVEDAD) {
        if (rx.test(limpio)) {
            const match = limpio.match(rx);
            return {
                estado: ESTADOS_ESTANDAR.NOVEDAD,
                resumen: `Novedad o retención reportada (${match ? match[0] : 'Alerta'})`,
                requiereCaptcha: false,
                confianza: 'alta'
            };
        }
    }

    // 3. TERCERA PRIORIDAD: LISTO_RETIRO (Disponible para retiro, en taquilla, oficina destino)
    // Solo se selecciona si NO está entregado ni presenta novedad previa
    for (const rx of PATRONES_ESTATUS.LISTO_RETIRO) {
        if (rx.test(limpio)) {
            const match = limpio.match(rx);
            return {
                estado: ESTADOS_ESTANDAR.LISTO_RETIRO,
                resumen: `Disponible para retiro (${match ? match[0] : 'En taquilla/oficina'})`,
                requiereCaptcha: false,
                confianza: 'alta'
            };
        }
    }

    // 4. CUARTA PRIORIDAD: EN_TRANSITO (En camino, en tránsito, despachado, en ruta)
    for (const rx of PATRONES_ESTATUS.EN_TRANSITO) {
        if (rx.test(limpio)) {
            const match = limpio.match(rx);
            return {
                estado: ESTADOS_ESTANDAR.EN_TRANSITO,
                resumen: `En tránsito (${match ? match[0] : 'En ruta activa'})`,
                requiereCaptcha: false,
                confianza: 'media'
            };
        }
    }

    // 5. Captcha o bloqueo (solo si NO se encontró ningún estado operativo anterior)
    for (const rx of PATRONES_ESTATUS.CAPTCHA_O_BLOQUEO) {
        if (rx.test(limpio)) {
            return {
                estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
                resumen: 'Se detectó verificación de seguridad o Captcha en el portal',
                requiereCaptcha: true,
                confianza: 'alta'
            };
        }
    }

    // 6. Detección de No Encontrado o Inválido
    for (const rx of PATRONES_ESTATUS.NO_REGISTRADO) {
        if (rx.test(limpio)) {
            return {
                estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
                resumen: 'Guía aún no registrada o inválida en el sistema de la encomienda',
                requiereCaptcha: false,
                confianza: 'media'
            };
        }
    }

    // Si el texto es muy corto o ambiguo
    const extracto = limpio.length > 90 ? limpio.substring(0, 90) + '...' : limpio;
    return {
        estado: ESTADOS_ESTANDAR.VERIFICAR_MANUAL,
        resumen: extracto || 'Información no concluyente (Revisar manualmente)',
        requiereCaptcha: false,
        confianza: 'baja'
    };
}
