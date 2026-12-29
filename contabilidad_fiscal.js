/**
 * =========================================================================
 * 📊 MÓDULO: CONTABILIDAD Y TRIBUTOS (VENEZUELA 2027+)
 * INVERSIONES FB PARTS, C.A. — RIF: J-50397111-8 (Terminal 8)
 * =========================================================================
 * Separación estricta entre:
 *  1) Contabilidad Fiscal Oficial (Facturas Fiscales / Reporte Z, Compras Fiscales / DUA,
 *     Retenciones híbridas, Libros SNAT/2011/0071, Declaración IVA / Municipal / ISLR Tarifa 2,
 *     Calendario SENIAT y Radar IA de Gaceta Oficial).
 *  2) Control Gerencial Interno (N/E, Pedidos, Reventas, Importaciones, Liquidaciones USD/EUR).
 */

export function initContabilidadModule(deps) {
    const { db, auth, SecuritySanitizer, firestore } = deps;
    const {
        collection,
        getDocs,
        getDoc,
        setDoc,
        addDoc,
        doc,
        updateDoc,
        deleteDoc,
        serverTimestamp
    } = firestore;

    const MESES_NOMBRE = [
        'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
        'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
    ];

    const DEFAULT_TRAMOS_ISLR = [
        { hastaUT: 2000, tasa: 15, sustraendoUT: 0 },
        { hastaUT: 3000, tasa: 22, sustraendoUT: 140 },
        { hastaUT: null, tasa: 34, sustraendoUT: 500 }
    ];

    const DEFAULT_PERFIL_FISCAL = {
        razonSocial: 'INVERSIONES FB PARTS, C.A.',
        rif: 'J-50397111-8',
        terminalRif: '8',
        condicionSeniat: 'ordinario',
        fechaInicioContabilidad: '2027-01-01',
        cierreEjercicio: '12-31',
        domicilioFiscal: 'Av. Panteón, Casa Nro. 20, Sector Norte 9, Caracas, Distrito Capital',
        jurisdiccionSeniat: 'Gerencia Regional de Tributos Internos Libertador',
        rubroObjeto: 'Compra, venta al mayor y detal, distribución e importación de repuestos, autopartes y accesorios automotrices e industriales',
        aplicaImpuestoMunicipal: false
    };

    const DEFAULT_PARAMETROS_TRIBUTARIOS = {
        alicuotaIvaGeneral: 16,
        alicuotaIvaReducida: 8,
        alicuotaIgtf: 3,
        alicuotaMunicipal: 2.0,
        diaLimiteIvaOrdinario: 15,
        diaLimiteRetIslr: 10,
        diaLimiteMunicipal: 15,
        valorUT: 43.00,
        tramosIslrTarifa2: DEFAULT_TRAMOS_ISLR.map(t => ({ ...t })),
        historialVigencias: [
            {
                vigenteDesde: '2027-01-01',
                gaceta: 'Configuración Base Ejercicio 2027',
                resumen: 'Parámetros iniciales Contribuyente Ordinario (IVA 16%, Reducida 8%, IGTF 3%, Municipal 2.0%, UT Bs. 43,00).',
                alicuotaIvaGeneral: 16,
                alicuotaIvaReducida: 8,
                alicuotaIgtf: 3,
                alicuotaMunicipal: 2.0,
                diaLimiteIvaOrdinario: 15,
                diaLimiteRetIslr: 10,
                diaLimiteMunicipal: 15,
                valorUT: 43.00,
                tramosIslrTarifa2: DEFAULT_TRAMOS_ISLR.map(t => ({ ...t }))
            }
        ]
    };

    const state = {
        initialized: false,
        activeSubtab: 'declarar',
        anio: 2027,
        mes: '01',
        perfilFiscal: { ...DEFAULT_PERFIL_FISCAL },
        parametros: structuredCloneSafe(DEFAULT_PARAMETROS_TRIBUTARIOS),
        facturasList: [],
        clientesList: [],
        retencionesList: [],
        comprasList: [],
        pedidosList: [],
        reventasList: [],
        importacionesList: [],
        liquidacionesList: [],
        cuentasPagarList: [],
        tasasHistoricasMap: {},
        tasaBCVViva: 0,
        tasaEURViva: 0,
        saldosPeriodos: {},
        obligacionesPorAnio: {},
        alertasGaceta: [],
        ultimoResultadoRadar: null,
        gacetaAdjuntos: [],
        speAdjuntos: [],
        spePreviewObligaciones: []
    };

    window._contabState = state;

    // =====================================================================
    // 🛠️ UTILIDADES DE FORMATO, FECHA Y SEGURIDAD
    // =====================================================================
    function structuredCloneSafe(obj) {
        try {
            return JSON.parse(JSON.stringify(obj));
        } catch (_) {
            return Object.assign({}, obj);
        }
    }

    function round2(n) {
        const num = Number(n) || 0;
        return Math.round((num + Number.EPSILON) * 100) / 100;
    }

    function round4(n) {
        const num = Number(n) || 0;
        return Math.round((num + Number.EPSILON) * 10000) / 10000;
    }

    function esc(val) {
        if (SecuritySanitizer && typeof SecuritySanitizer.escapeHtml === 'function') {
            return SecuritySanitizer.escapeHtml(val);
        }
        return String(val ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function parseNum(val) {
        if (val === null || val === undefined || val === '') return 0;
        if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
        let s = String(val).trim();
        if (!s) return 0;
        s = s.replace(/Bs\.?|VES|USD|EUR|\$|€|\s+/gi, '').trim();
        if (!s) return 0;
        const hasComma = s.includes(',');
        const hasDot = s.includes('.');
        if (hasComma && hasDot) {
            if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
                s = s.replace(/\./g, '').replace(',', '.');
            } else {
                s = s.replace(/,/g, '');
            }
        } else if (hasComma) {
            const parts = s.split(',');
            if (parts.length === 2 && parts[1].length <= 2) {
                s = s.replace(',', '.');
            } else if (parts.length === 2 && parts[1].length === 3 && parts[0].length >= 1) {
                // Ambiguous 1,250 vs 1,2500 -> in VE decimals usually 2, thousands 3
                s = s.replace(/,/g, '');
            } else {
                s = s.replace(',', '.');
            }
        }
        const n = parseFloat(s.replace(/[^0-9.-]/g, ''));
        return Number.isFinite(n) ? n : 0;
    }

    function fmtBs(val) {
        const n = Number(val || 0);
        return 'Bs. ' + n.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtNum(val, dec = 2) {
        const n = Number(val || 0);
        return n.toLocaleString('es-VE', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    }

    function fmtUsd(val) {
        const n = Number(val || 0);
        return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtEur(val) {
        const n = Number(val || 0);
        return '€' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function extraerTerminalRif(rif) {
        const digits = String(rif || '').replace(/\D+/g, '');
        return digits ? digits.slice(-1) : '8';
    }

    function normalizarRif(rif) {
        return String(rif || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    }

    function esRifValido(rif) {
        const clean = String(rif || '').trim().toUpperCase();
        if (!clean || clean === 'N/A' || clean === 'V-00000000' || clean === '00000000') return false;
        return /^[VEJPGC]-?\d{6,9}-?\d?$/i.test(clean);
    }

    function normalizarNroFactura(nro) {
        const raw = String(nro || '').trim().toUpperCase();
        if (!raw) return '';
        const noZeros = raw.replace(/^0+/, '');
        return noZeros || '0';
    }

    function normalizarNombre(nombre) {
        return String(nombre || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function parseFechaContable(raw, fallbackTs = null) {
        let d = null;
        if (raw) {
            if (raw instanceof Date && !isNaN(raw.getTime())) {
                d = raw;
            } else if (typeof raw === 'number' && Number.isFinite(raw)) {
                d = new Date(raw);
            } else if (typeof raw === 'object') {
                if (typeof raw.toDate === 'function') {
                    try { d = raw.toDate(); } catch (_) {}
                } else if (typeof raw.seconds === 'number') {
                    d = new Date(raw.seconds * 1000);
                }
            } else {
                const s = String(raw).trim();
                const ymd = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
                if (ymd) {
                    const y = parseInt(ymd[1], 10);
                    const m = parseInt(ymd[2], 10);
                    const day = parseInt(ymd[3], 10);
                    d = new Date(y, m - 1, day, 12, 0, 0);
                } else {
                    const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
                    if (dmy) {
                        const day = parseInt(dmy[1], 10);
                        const m = parseInt(dmy[2], 10);
                        let y = parseInt(dmy[3], 10);
                        if (y < 100) y += 2000;
                        d = new Date(y, m - 1, day, 12, 0, 0);
                    } else if (typeof window.parseFechaSegura === 'function') {
                        d = window.parseFechaSegura(s);
                    }
                }
            }
        }
        if ((!d || isNaN(d.getTime())) && fallbackTs) {
            const dt = new Date(fallbackTs);
            if (!isNaN(dt.getTime())) d = dt;
        }
        if (!d || isNaN(d.getTime())) return null;
        const year = d.getFullYear();
        const month = d.getMonth() + 1;
        const day = d.getDate();
        const mm = String(month).padStart(2, '0');
        const dd = String(day).padStart(2, '0');
        return {
            iso: `${year}-${mm}-${dd}`,
            dmy: `${dd}/${mm}/${year}`,
            ym: `${year}-${mm}`,
            year,
            month,
            day,
            dateObj: new Date(year, month - 1, day, 12, 0, 0)
        };
    }

    function fechaHoyISO() {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    }

    function diasEntreISO(desdeISO, hastaISO) {
        const a = parseFechaContable(desdeISO);
        const b = parseFechaContable(hastaISO);
        if (!a || !b) return 0;
        const ms = b.dateObj.getTime() - a.dateObj.getTime();
        return Math.round(ms / 86400000);
    }

    function toast(icon, title, text = '') {
        if (typeof Swal !== 'undefined') {
            Swal.mixin({
                toast: true,
                position: 'top-end',
                showConfirmButton: false,
                timer: 3200,
                timerProgressBar: true
            }).fire({ icon, title, text });
        } else if (text || title) {
            console.log(`[Contabilidad] ${title} ${text}`);
        }
    }

    async function copiarTexto(txt, btnEl = null) {
        const str = String(txt ?? '');
        let ok = false;
        if (typeof window.copiarTextoSeguro === 'function') {
            ok = await window.copiarTextoSeguro(str);
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
            try {
                await navigator.clipboard.writeText(str);
                ok = true;
            } catch (_) {}
        }
        if (!ok) {
            prompt('Copia este valor:', str);
        } else {
            if (btnEl) {
                const orig = btnEl.innerHTML;
                btnEl.innerHTML = '<i class="fas fa-check"></i> Copiado';
                btnEl.classList.add('copied');
                setTimeout(() => {
                    btnEl.innerHTML = orig;
                    btnEl.classList.remove('copied');
                }, 1400);
            }
            toast('success', 'Copiado al portapapeles', str.length <= 60 ? str : '');
        }
    }

    // =====================================================================
    // ⚙️ CONFIGURACIÓN DINÁMICA Y VIGENCIAS (BLOQUE 1)
    // =====================================================================
    function obtenerParametrosVigentesParaFecha(fechaISO) {
        const base = state.parametros || DEFAULT_PARAMETROS_TRIBUTARIOS;
        const vigencias = Array.isArray(base.historialVigencias) ? [...base.historialVigencias] : [];
        if (!fechaISO || vigencias.length === 0) return base;

        vigencias.sort((a, b) => String(b.vigenteDesde || '').localeCompare(String(a.vigenteDesde || '')));
        const match = vigencias.find(v => v.vigenteDesde && fechaISO >= v.vigenteDesde);
        if (!match) return base;
        return {
            ...base,
            alicuotaIvaGeneral: match.alicuotaIvaGeneral ?? base.alicuotaIvaGeneral,
            alicuotaIvaReducida: match.alicuotaIvaReducida ?? base.alicuotaIvaReducida,
            alicuotaIgtf: match.alicuotaIgtf ?? base.alicuotaIgtf,
            alicuotaMunicipal: match.alicuotaMunicipal ?? base.alicuotaMunicipal,
            diaLimiteIvaOrdinario: match.diaLimiteIvaOrdinario ?? base.diaLimiteIvaOrdinario,
            diaLimiteRetIslr: match.diaLimiteRetIslr ?? base.diaLimiteRetIslr,
            diaLimiteMunicipal: match.diaLimiteMunicipal ?? base.diaLimiteMunicipal,
            valorUT: match.valorUT ?? base.valorUT,
            tramosIslrTarifa2: Array.isArray(match.tramosIslrTarifa2) && match.tramosIslrTarifa2.length > 0
                ? match.tramosIslrTarifa2
                : base.tramosIslrTarifa2
        };
    }

    function obtenerParametrosPeriodoActual() {
        const fechaFinMes = `${state.anio}-${state.mes}-28`;
        return obtenerParametrosVigentesParaFecha(fechaFinMes);
    }

    function estaEnPeriodoPermitido(fechaInfo) {
        if (!fechaInfo) return false;
        const cutoff = state.perfilFiscal.fechaInicioContabilidad || '2027-01-01';
        const cutoffYear = parseInt(cutoff.slice(0, 4), 10) || 2027;
        // Regla estricta: si estamos viendo >= 2027, excluir registros anteriores a fechaInicioContabilidad (01/01/2027)
        if (state.anio >= cutoffYear && fechaInfo.iso < cutoff) {
            return false;
        }
        return true;
    }

    async function cargarConfiguracionFiscal() {
        try {
            const [perfilSnap, paramSnap] = await Promise.all([
                getDoc(doc(db, 'configuracion', 'perfil_fiscal')),
                getDoc(doc(db, 'configuracion', 'parametros_tributarios'))
            ]);

            if (perfilSnap.exists()) {
                const d = perfilSnap.data();
                const razonRaw = String(d.razonSocial || '').trim();
                const esNombreLegacy = !razonRaw || /^Inversiones\s+F&B\s+Parts,\s*C\.A\.$/i.test(razonRaw);
                state.perfilFiscal = {
                    ...DEFAULT_PERFIL_FISCAL,
                    ...d,
                    razonSocial: esNombreLegacy ? DEFAULT_PERFIL_FISCAL.razonSocial : razonRaw,
                    domicilioFiscal: String(d.domicilioFiscal || '').trim() || DEFAULT_PERFIL_FISCAL.domicilioFiscal,
                    jurisdiccionSeniat: String(d.jurisdiccionSeniat || '').trim() || DEFAULT_PERFIL_FISCAL.jurisdiccionSeniat,
                    rubroObjeto: String(d.rubroObjeto || '').trim() || DEFAULT_PERFIL_FISCAL.rubroObjeto,
                    aplicaImpuestoMunicipal: typeof d.aplicaImpuestoMunicipal === 'boolean' ? d.aplicaImpuestoMunicipal : false,
                    terminalRif: extraerTerminalRif(d.rif || DEFAULT_PERFIL_FISCAL.rif)
                };
            } else {
                state.perfilFiscal = { ...DEFAULT_PERFIL_FISCAL };
                if (auth?.currentUser) {
                    await setDoc(doc(db, 'configuracion', 'perfil_fiscal'), state.perfilFiscal, { merge: true }).catch(() => {});
                }
            }

            if (paramSnap.exists()) {
                const p = paramSnap.data();
                state.parametros = {
                    ...DEFAULT_PARAMETROS_TRIBUTARIOS,
                    ...p,
                    tramosIslrTarifa2: Array.isArray(p.tramosIslrTarifa2) && p.tramosIslrTarifa2.length > 0
                        ? p.tramosIslrTarifa2
                        : DEFAULT_TRAMOS_ISLR.map(t => ({ ...t })),
                    historialVigencias: Array.isArray(p.historialVigencias) && p.historialVigencias.length > 0
                        ? p.historialVigencias
                        : structuredCloneSafe(DEFAULT_PARAMETROS_TRIBUTARIOS.historialVigencias)
                };
            } else {
                state.parametros = structuredCloneSafe(DEFAULT_PARAMETROS_TRIBUTARIOS);
                if (auth?.currentUser) {
                    await setDoc(doc(db, 'configuracion', 'parametros_tributarios'), state.parametros, { merge: true }).catch(() => {});
                }
            }
        } catch (err) {
            console.warn('[Contabilidad] Aviso cargando configuración fiscal:', err?.message);
        }
    }

    // =====================================================================
    // 📥 CARGA DE DATOS DESDE FIRESTORE
    // =====================================================================
    async function cargarDatosContables(forceReload = false) {
        await cargarConfiguracionFiscal();

        // Tasas actuales BCV / EUR
        try {
            const [bcvSnap, eurSnap, tasasHistSnap] = await Promise.all([
                getDoc(doc(db, 'configuracion', 'tasa_bcv')),
                getDoc(doc(db, 'configuracion', 'tasa_euro')),
                getDocs(collection(db, 'tasas_bcv'))
            ]);
            if (bcvSnap.exists()) {
                state.tasaBCVViva = parseNum(bcvSnap.data().Valor ?? bcvSnap.data().valor ?? bcvSnap.data().tasa) || window.tasaVivaBCV || 1;
            } else {
                state.tasaBCVViva = window.tasaVivaBCV || window._ultimoUsdBcv || 1;
            }
            if (eurSnap.exists()) {
                state.tasaEURViva = parseNum(eurSnap.data().Valor ?? eurSnap.data().valor ?? eurSnap.data().tasa) || window.tasaVivaEUR || state.tasaBCVViva;
            } else {
                state.tasaEURViva = window.tasaVivaEUR || state.tasaBCVViva;
            }
            state.tasasHistoricasMap = {};
            tasasHistSnap.forEach(d => {
                const v = d.data();
                state.tasasHistoricasMap[d.id] = {
                    usd: parseNum(v.usd),
                    eur: parseNum(v.eur)
                };
            });
        } catch (e) {
            state.tasaBCVViva = window.tasaVivaBCV || 1;
            state.tasaEURViva = window.tasaVivaEUR || state.tasaBCVViva;
        }

        // Cargar colecciones fiscales y gerenciales en paralelo
        const [
            facSnap,
            cliSnap,
            retSnap,
            compSnap,
            pedSnap,
            revSnap,
            impSnap,
            liqSnap,
            cxpSnap,
            saldosSnap,
            alertaSnap
        ] = await Promise.all([
            getDocs(collection(db, 'facturas')).catch(() => ({ forEach: () => {} })),
            getDocs(collection(db, 'clientes')).catch(() => ({ forEach: () => {} })),
            getDocs(collection(db, 'retenciones')).catch(() => ({ forEach: () => {} })),
            getDocs(collection(db, 'compras_fiscales')).catch(() => ({ forEach: () => {} })),
            getDocs(collection(db, 'pedidos')).catch(() => ({ forEach: () => {} })),
            getDocs(collection(db, 'reventas_gastos')).catch(() => ({ forEach: () => {} })),
            getDocs(collection(db, 'importaciones')).catch(() => ({ forEach: () => {} })),
            getDocs(collection(db, 'liquidaciones_motorizados')).catch(() => ({ forEach: () => {} })),
            getDocs(collection(db, 'cuentas_pagar')).catch(() => ({ forEach: () => {} })),
            getDocs(collection(db, 'contabilidad_saldos')).catch(() => ({ forEach: () => {} })),
            getDocs(collection(db, 'alertas_gaceta')).catch(() => ({ forEach: () => {} }))
        ]);

        state.facturasList = [];
        facSnap.forEach(d => state.facturasList.push({ id: d.id, ...d.data() }));

        state.clientesList = [];
        cliSnap.forEach(d => state.clientesList.push({ id: d.id, ...d.data() }));

        state.retencionesList = [];
        retSnap.forEach(d => state.retencionesList.push({ id: d.id, ...d.data() }));

        state.comprasList = [];
        compSnap.forEach(d => state.comprasList.push({ id: d.id, ...d.data() }));

        state.pedidosList = [];
        pedSnap.forEach(d => state.pedidosList.push({ id: d.id, ...d.data() }));

        state.reventasList = [];
        revSnap.forEach(d => state.reventasList.push({ id: d.id, ...d.data() }));

        state.importacionesList = [];
        impSnap.forEach(d => state.importacionesList.push({ id: d.id, ...d.data() }));

        state.liquidacionesList = [];
        liqSnap.forEach(d => state.liquidacionesList.push({ id: d.id, ...d.data() }));

        state.cuentasPagarList = [];
        cxpSnap.forEach(d => state.cuentasPagarList.push({ id: d.id, ...d.data() }));

        state.saldosPeriodos = {};
        saldosSnap.forEach(d => { state.saldosPeriodos[d.id] = d.data(); });

        state.alertasGaceta = [];
        alertaSnap.forEach(d => state.alertasGaceta.push({ id: d.id, ...d.data() }));
        state.alertasGaceta.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

        await asegurarCalendarioAnio(state.anio);
        if (forceReload) {
            if (typeof window.actualizarCentroAlertas === 'function') {
                window.actualizarCentroAlertas();
            }
        }
    }

    // =====================================================================
    // 🔒 REGLA ESTRICTA DE SEPARACIÓN FISCAL VS NO FISCAL (BLOQUE 2)
    // =====================================================================
    function esFacturaFiscalOficial(fac) {
        if (!fac || typeof fac !== 'object') return false;
        if (fac.esFiscal === false || fac.aplicaIva === false) return false;
        if (fac.tipoEmision === 'nota_entrega_simple') return false;

        const tipo = String(fac.tipoDocumento || fac.tipo || '').trim();
        if (/nota_entrega_simple|nota\s*de\s*entrega|\bn\/?e\b|no\s*fiscal|presupuesto|cotizaci/i.test(tipo)) return false;

        const nro = String(fac.nro || '').trim().toUpperCase();
        if (!nro) return false;
        // Convención actual del sistema (filtrarTipoFactura): N/E termina en 'N'
        if (nro.endsWith('N') && fac.esFiscal !== true) return false;

        // Cualquier documento sin bandera fiscal explícita ni IVA ni base exenta tampoco entra al Libro de Ventas
        if (
            fac.esFiscal !== true
            && fac.tipoDocumento !== 'factura_fiscal'
            && parseNum(fac.iva) <= 0.005
            && parseNum(fac.debitoFiscalBs) <= 0.005
            && parseNum(fac.exentoBs) <= 0.005
        ) {
            return false;
        }

        return true;
    }

    function resolverTasaBsFactura(fac, fechaInfo) {
        const moneda = String(fac.moneda || 'USD').toUpperCase().trim();
        if (moneda === 'VES' || moneda === 'BS') {
            return { tasa: 1, inferida: false, fuente: 'VES Nativo' };
        }
        const tasaFiscal = parseNum(fac.tasaBcvFiscal);
        if (tasaFiscal > 1) {
            return { tasa: tasaFiscal, inferida: false, fuente: 'Tasa Fiscal Guardada' };
        }
        const tasaDoc = parseNum(fac.tasaBCV || fac.tasa);
        const hist = fechaInfo && state.tasasHistoricasMap[fechaInfo.iso];

        if (moneda === 'EUR') {
            if (tasaDoc > 10) return { tasa: tasaDoc, inferida: false, fuente: 'Factura EUR/Bs' };
            if (hist && hist.eur > 10) return { tasa: hist.eur, inferida: true, fuente: 'Histórico EUR BCV' };
            if (state.tasaEURViva > 10) return { tasa: state.tasaEURViva, inferida: true, fuente: 'Euro BCV Vivo (Verificar)' };
            const usdRef = (hist && hist.usd > 1) ? hist.usd : (state.tasaBCVViva > 1 ? state.tasaBCVViva : 1);
            const ratioEur = (tasaDoc > 0 && tasaDoc < 10) ? tasaDoc : 1.08;
            return { tasa: round4(usdRef * ratioEur), inferida: true, fuente: 'Estimado EUR→Bs' };
        }

        // USD
        if (tasaDoc > 1) return { tasa: tasaDoc, inferida: false, fuente: 'Tasa BCV en Factura' };
        if (hist && hist.usd > 1) return { tasa: hist.usd, inferida: true, fuente: 'Histórico BCV' };
        if (window.bcvHistoricoCache && fechaInfo && window.bcvHistoricoCache[fechaInfo.iso]?.tasa > 1) {
            return { tasa: Number(window.bcvHistoricoCache[fechaInfo.iso].tasa), inferida: true, fuente: 'Caché BCV' };
        }
        return {
            tasa: state.tasaBCVViva > 1 ? state.tasaBCVViva : 1,
            inferida: true,
            fuente: state.tasaBCVViva > 1 ? 'BCV Vivo (Verificar)' : 'Sin tasa BCV'
        };
    }

    function buscarClientePorFactura(fac) {
        if (!fac) return null;
        if (fac.clienteId) {
            const byId = state.clientesList.find(c => c.id === fac.clienteId);
            if (byId) return byId;
        }
        const rifFac = normalizarRif(fac.rif);
        if (rifFac && rifFac !== 'V00000000') {
            const byRif = state.clientesList.find(c => normalizarRif(c.rif) === rifFac);
            if (byRif) return byRif;
        }
        const nomFac = normalizarNombre(fac.cliente);
        if (nomFac) {
            const byName = state.clientesList.find(c => normalizarNombre(c.nombre) === nomFac);
            if (byName) return byName;
        }
        return null;
    }

    // =====================================================================
    // 🤝 MOTOR HÍBRIDO DE RETENCIONES (BLOQUE 3)
    // =====================================================================
    function resolverRetencionFactura(fac, baseImponibleBs, debitoFiscalBs, tasaUsada, clienteObj) {
        const nroNorm = normalizarNroFactura(fac.nro);
        const matchesArchivo = nroNorm
            ? state.retencionesList.filter(r => normalizarNroFactura(r.Factura ?? r.factura ?? r.FACTURA) === nroNorm)
            : [];

        // Construir datos archivados si existen en colección `retenciones`
        let archivoMontoBs = 0;
        let archivoLinkPdf = '';
        let archivoComprobante = '';
        let archivoIslrBs = 0;
        if (matchesArchivo.length > 0) {
            matchesArchivo.forEach(ret => {
                let m = parseNum(ret.ivaRetenidoBs ?? ret.montoBs ?? ret.monto ?? 0);
                if (String(ret.moneda || '').toUpperCase() === 'USD' && tasaUsada > 1) {
                    m = round2(m * tasaUsada);
                }
                archivoMontoBs = round2(archivoMontoBs + m);
                archivoIslrBs = round2(archivoIslrBs + parseNum(ret.islrRetenidoBs ?? ret.montoIslr ?? 0));
                if (!archivoLinkPdf && (ret.link_pdf || ret.linkPdf || ret.pdf)) {
                    archivoLinkPdf = String(ret.link_pdf || ret.linkPdf || ret.pdf).trim();
                }
                if (!archivoComprobante && (ret.nroComprobante || ret.comprobante || ret.numero)) {
                    archivoComprobante = String(ret.nroComprobante || ret.comprobante || ret.numero).trim();
                }
            });
        }

        const manual = fac.retencionManual && fac.retencionManual.overrideActivo ? fac.retencionManual : null;

        // 1. Override manual explícito en la factura
        if (manual) {
            if (!manual.retiene) {
                return {
                    origen: 'manual_no',
                    retiene: false,
                    pctIva: 0,
                    ivaRetenidoBs: 0,
                    islrRetenidoBs: 0,
                    nroComprobante: '',
                    linkPdf: archivoLinkPdf || '',
                    tienePdf: false,
                    pendientePdf: false,
                    nota: manual.nota || ''
                };
            }
            const pctIva = parseNum(manual.porcentajeIva);
            const ivaRet = manual.montoIvaRetenidoBs !== undefined && manual.montoIvaRetenidoBs !== null
                ? round2(parseNum(manual.montoIvaRetenidoBs))
                : round2(debitoFiscalBs * (pctIva / 100));
            const linkPdf = String(manual.linkPdf || archivoLinkPdf || '').trim();
            const tienePdf = Boolean(linkPdf);
            const nroComp = String(manual.nroComprobante || archivoComprobante || '').trim();
            const islrRet = round2(parseNum(manual.montoIslrRetenidoBs));
            return {
                origen: tienePdf && matchesArchivo.length > 0 ? 'archivo_y_manual' : 'manual',
                retiene: true,
                pctIva,
                ivaRetenidoBs: ivaRet,
                islrRetenidoBs: islrRet,
                nroComprobante: nroComp,
                linkPdf,
                tienePdf,
                pendientePdf: !tienePdf && ivaRet > 0,
                nota: manual.nota || ''
            };
        }

        // 2. Cruce automático desde colección `retenciones`
        if (matchesArchivo.length > 0) {
            let pctCalc = 0;
            if (debitoFiscalBs > 0 && archivoMontoBs > 0) {
                const rawPct = (archivoMontoBs / debitoFiscalBs) * 100;
                if (Math.abs(rawPct - 75) <= 1.2) pctCalc = 75;
                else if (Math.abs(rawPct - 100) <= 1.2) pctCalc = 100;
                else pctCalc = round2(rawPct);
            } else if (clienteObj?.porcentajeRetencionIva) {
                pctCalc = parseNum(clienteObj.porcentajeRetencionIva);
            }
            const islrProy = archivoIslrBs > 0
                ? archivoIslrBs
                : (clienteObj?.esAgenteRetencion && parseNum(clienteObj?.porcentajeRetencionIslr) > 0
                    ? round2(baseImponibleBs * (parseNum(clienteObj.porcentajeRetencionIslr) / 100))
                    : 0);

            return {
                origen: 'archivo',
                retiene: true,
                pctIva: pctCalc,
                ivaRetenidoBs: archivoMontoBs,
                islrRetenidoBs: islrProy,
                nroComprobante: archivoComprobante,
                linkPdf: archivoLinkPdf,
                tienePdf: Boolean(archivoLinkPdf),
                pendientePdf: !Boolean(archivoLinkPdf),
                nota: 'Cruce automático con colección retenciones'
            };
        }

        // 3. Cálculo automático por configuración tributaria del Cliente (Sin PDF aún)
        const pctClienteIva = parseNum(clienteObj?.porcentajeRetencionIva);
        if (clienteObj?.esAgenteRetencion === true && pctClienteIva > 0) {
            const ivaRet = round2(debitoFiscalBs * (pctClienteIva / 100));
            const pctClienteIslr = parseNum(clienteObj?.porcentajeRetencionIslr);
            const islrRet = pctClienteIslr > 0 ? round2(baseImponibleBs * (pctClienteIslr / 100)) : 0;
            return {
                origen: 'cliente_pendiente',
                retiene: true,
                pctIva: pctClienteIva,
                ivaRetenidoBs: ivaRet,
                islrRetenidoBs: islrRet,
                nroComprobante: '',
                linkPdf: '',
                tienePdf: false,
                pendientePdf: true,
                nota: 'Calculada automáticamente según ficha del cliente (pendiente PDF)'
            };
        }

        return {
            origen: 'ninguna',
            retiene: false,
            pctIva: 0,
            ivaRetenidoBs: 0,
            islrRetenidoBs: 0,
            nroComprobante: '',
            linkPdf: '',
            tienePdf: false,
            pendientePdf: false,
            nota: ''
        };
    }

    // =====================================================================
    // 📘 PROCESAMIENTO DE LIBRO DE VENTAS + AUDITORÍA (BLOQUE 4)
    // =====================================================================
    function construirRegistroVentaFiscal(fac) {
        const fechaInfo = parseFechaContable(fac.fechaEmision || fac.fecha || fac.fechaFacturacion, fac.timestamp);
        if (!fechaInfo) return null;

        const esAnulada = String(fac.estatusComercial || '').toLowerCase() === 'anulada';
        const paramVig = obtenerParametrosVigentesParaFecha(fechaInfo.iso);
        const tasaRes = resolverTasaBsFactura(fac, fechaInfo);
        const tasa = tasaRes.tasa || 1;

        const alicuota = fac.alicuotaIva !== undefined && fac.alicuotaIva !== null && fac.alicuotaIva !== ''
            ? parseNum(fac.alicuotaIva)
            : Number(paramVig.alicuotaIvaGeneral ?? 16);

        let totalConIvaBs = 0;
        let exentoBs = 0;
        let baseImponibleBs = 0;
        let debitoFiscalBs = 0;
        let igtfPercibidoBs = 0;

        if (!esAnulada) {
            if (fac.baseImponibleBs !== undefined && fac.totalConIvaBs !== undefined) {
                totalConIvaBs = round2(parseNum(fac.totalConIvaBs));
                exentoBs = round2(parseNum(fac.exentoBs));
                baseImponibleBs = round2(parseNum(fac.baseImponibleBs));
                debitoFiscalBs = round2(parseNum(fac.debitoFiscalBs));
                igtfPercibidoBs = round2(parseNum(fac.igtfPercibidoBs));
            } else {
                const rawTotal = parseNum(fac.total);
                const rawSub = parseNum(fac.subtotal);
                const rawDesc = parseNum(fac.descuento);
                const rawIva = parseNum(fac.iva);
                const rawExento = parseNum(fac.exento);

                totalConIvaBs = round2(rawTotal * tasa);
                exentoBs = round2(rawExento * tasa);

                if (rawSub > 0 || rawIva > 0) {
                    const netoOrig = Math.max(0, rawSub - rawDesc - rawExento);
                    baseImponibleBs = round2(netoOrig * tasa);
                    debitoFiscalBs = round2(rawIva * tasa);
                    if (totalConIvaBs === 0 && (baseImponibleBs > 0 || exentoBs > 0)) {
                        totalConIvaBs = round2(baseImponibleBs + debitoFiscalBs + exentoBs);
                    }
                } else if (totalConIvaBs > 0) {
                    const gravadoTotal = Math.max(0, totalConIvaBs - exentoBs);
                    baseImponibleBs = round2(gravadoTotal / (1 + alicuota / 100));
                    debitoFiscalBs = round2(gravadoTotal - baseImponibleBs);
                }
                igtfPercibidoBs = round2(parseNum(fac.igtfPercibidoBs || (parseNum(fac.igtf) * tasa)));
            }
        }

        const clienteObj = buscarClientePorFactura(fac);
        const retencion = esAnulada
            ? { origen: 'ninguna', retiene: false, pctIva: 0, ivaRetenidoBs: 0, islrRetenidoBs: 0, nroComprobante: '', linkPdf: '', tienePdf: false, pendientePdf: false }
            : resolverRetencionFactura(fac, baseImponibleBs, debitoFiscalBs, tasa, clienteObj);

        // Auditoría SNAT/2011/0071
        const errores = [];
        const advertencias = [];
        if (!esAnulada) {
            const ivaEsperado = baseImponibleBs * (alicuota / 100);
            if (Math.abs(ivaEsperado - debitoFiscalBs) > 0.02) {
                errores.push(`IVA calculado (${fmtBs(ivaEsperado)}) ≠ Débito registrado (${fmtBs(debitoFiscalBs)})`);
            }
            const sumaTotal = baseImponibleBs + debitoFiscalBs + exentoBs;
            if (Math.abs(sumaTotal - totalConIvaBs) > 0.02) {
                errores.push(`Base + IVA + Exento (${fmtBs(sumaTotal)}) ≠ Total (${fmtBs(totalConIvaBs)})`);
            }
            if (retencion.retiene && retencion.pctIva > 0) {
                const retEsperada = debitoFiscalBs * (retencion.pctIva / 100);
                if (Math.abs(retEsperada - retencion.ivaRetenidoBs) > 0.05) {
                    advertencias.push(`Retención (${fmtBs(retencion.ivaRetenidoBs)}) difiere del ${retencion.pctIva}% (${fmtBs(retEsperada)})`);
                }
            }
            if (!esRifValido(fac.rif)) {
                errores.push('RIF del cliente faltante o inválido');
            }
            if (!String(fac.nro || '').trim()) {
                errores.push('N° de Factura Fiscal faltante');
            }
            if (!String(fac.nroControl || '').trim()) {
                advertencias.push('Falta N° de Control fiscal');
            }
            if (tasaRes.inferida && String(fac.moneda || 'USD').toUpperCase() !== 'VES' && fac.baseImponibleBs === undefined) {
                advertencias.push(`Conversión Bs estimada (${tasaRes.fuente}: ${fmtNum(tasa, 2)})`);
            }
        }

        return {
            docId: fac.id,
            raw: fac,
            fechaInfo,
            rif: String(fac.rif || '').trim().toUpperCase(),
            cliente: String(fac.cliente || 'Cliente').trim(),
            nroFactura: String(fac.nro || '').trim(),
            nroControl: String(fac.nroControl || '').trim(),
            tipoDocumento: fac.tipoDocumento || 'Factura Fiscal',
            esAnulada,
            notaCredito: String(fac.notaCredito || '').trim(),
            totalConIvaBs,
            exentoBs,
            baseImponibleBs,
            alicuota,
            debitoFiscalBs,
            igtfPercibidoBs,
            tasaUsada: tasa,
            tasaFuente: tasaRes.fuente,
            clienteObj,
            retencion,
            auditoria: {
                ok: errores.length === 0 && advertencias.length === 0,
                tieneErrores: errores.length > 0,
                tieneAdvertencias: advertencias.length > 0,
                errores,
                advertencias
            }
        };
    }

    function obtenerVentasFiscalesFiltradas(anioTarget, mesTarget = null) {
        const cutoff = state.perfilFiscal.fechaInicioContabilidad || '2027-01-01';
        const cutoffYear = parseInt(cutoff.slice(0, 4), 10) || 2027;
        const rows = [];

        state.facturasList.forEach(fac => {
            if (!esFacturaFiscalOficial(fac)) return;
            const reg = construirRegistroVentaFiscal(fac);
            if (!reg) return;
            if (anioTarget >= cutoffYear && reg.fechaInfo.iso < cutoff) return;
            if (reg.fechaInfo.year !== anioTarget) return;
            if (mesTarget && String(reg.fechaInfo.month).padStart(2, '0') !== String(mesTarget).padStart(2, '0')) return;
            rows.push(reg);
        });

        rows.sort((a, b) => {
            const cmpFecha = a.fechaInfo.iso.localeCompare(b.fechaInfo.iso);
            if (cmpFecha !== 0) return cmpFecha;
            return (parseInt(a.nroFactura.replace(/\D/g, ''), 10) || 0) - (parseInt(b.nroFactura.replace(/\D/g, ''), 10) || 0);
        });
        return rows;
    }

    function obtenerComprasFiscalesFiltradas(anioTarget, mesTarget = null) {
        const cutoff = state.perfilFiscal.fechaInicioContabilidad || '2027-01-01';
        const cutoffYear = parseInt(cutoff.slice(0, 4), 10) || 2027;
        const rows = [];

        state.comprasList.forEach(comp => {
            const fechaInfo = parseFechaContable(comp.fecha, comp.timestamp);
            if (!fechaInfo) return;
            if (anioTarget >= cutoffYear && fechaInfo.iso < cutoff) return;
            if (fechaInfo.year !== anioTarget) return;
            if (mesTarget && String(fechaInfo.month).padStart(2, '0') !== String(mesTarget).padStart(2, '0')) return;

            const totalConIvaBs = round2(parseNum(comp.totalConIvaBs));
            const montoExentoBs = round2(parseNum(comp.montoExentoBs));
            const baseImponibleBs = round2(parseNum(comp.baseImponibleBs));
            const alicuotaIva = parseNum(comp.alicuotaIva || 16);
            const creditoFiscalBs = round2(parseNum(comp.creditoFiscalBs));
            const retencionIvaPracticadaBs = round2(parseNum(comp.retencionIvaPracticadaBs));
            const retencionIslrPracticadaBs = round2(parseNum(comp.retencionIslrPracticadaBs));

            rows.push({
                docId: comp.id,
                raw: comp,
                fechaInfo,
                rifProveedor: String(comp.rifProveedor || '').trim().toUpperCase(),
                razonSocial: String(comp.razonSocial || '').trim(),
                nroFactura: String(comp.nroFactura || '').trim(),
                nroControl: String(comp.nroControl || '').trim(),
                tipo: comp.tipo || 'Compra Nacional',
                totalConIvaBs,
                montoExentoBs,
                baseImponibleBs,
                alicuotaIva,
                creditoFiscalBs,
                categoriaIslr: comp.categoriaIslr || 'Costo de Mercancía / Repuestos',
                retencionIvaPracticadaBs,
                retencionIslrPracticadaBs,
                nroComprobanteRetencion: String(comp.nroComprobanteRetencion || '').trim(),
                nota: String(comp.nota || '').trim()
            });
        });

        rows.sort((a, b) => a.fechaInfo.iso.localeCompare(b.fechaInfo.iso));
        return rows;
    }

    // =====================================================================
    // 🧾 CÁLCULO INTEGRAL DEL PERÍODO Y PROYECCIÓN ISLR (BLOQUE 5)
    // =====================================================================
    function calcularResumenFiscalMes(anioTarget, mesTarget) {
        const ventas = obtenerVentasFiscalesFiltradas(anioTarget, mesTarget);
        const compras = obtenerComprasFiscalesFiltradas(anioTarget, mesTarget);
        const periodoKey = `${anioTarget}-${String(mesTarget).padStart(2, '0')}`;
        const paramMes = obtenerParametrosVigentesParaFecha(`${periodoKey}-28`);

        let vTotalConIva = 0, vExentas = 0, vBase = 0, vDebito = 0, vIgtf = 0;
        let retIvaConPdf = 0, retIvaPendPdf = 0, retIslrSufridoMes = 0;
        const facturasPendientesPdf = [];
        let erroresCount = 0, advertenciasCount = 0;

        ventas.forEach(v => {
            if (!v.esAnulada) {
                vTotalConIva = round2(vTotalConIva + v.totalConIvaBs);
                vExentas = round2(vExentas + v.exentoBs);
                vBase = round2(vBase + v.baseImponibleBs);
                vDebito = round2(vDebito + v.debitoFiscalBs);
                vIgtf = round2(vIgtf + v.igtfPercibidoBs);

                if (v.retencion.retiene && v.retencion.ivaRetenidoBs > 0) {
                    if (v.retencion.tienePdf) {
                        retIvaConPdf = round2(retIvaConPdf + v.retencion.ivaRetenidoBs);
                    } else {
                        retIvaPendPdf = round2(retIvaPendPdf + v.retencion.ivaRetenidoBs);
                        facturasPendientesPdf.push(v);
                    }
                }
                retIslrSufridoMes = round2(retIslrSufridoMes + (v.retencion.islrRetenidoBs || 0));
            }
            if (v.auditoria.tieneErrores) erroresCount++;
            else if (v.auditoria.tieneAdvertencias) advertenciasCount++;
        });

        let cTotalConIva = 0, cExentas = 0, cBase = 0, cCredito = 0;
        let cRetIvaPracticada = 0, cRetIslrPracticada = 0;
        compras.forEach(c => {
            cTotalConIva = round2(cTotalConIva + c.totalConIvaBs);
            cExentas = round2(cExentas + c.montoExentoBs);
            cBase = round2(cBase + c.baseImponibleBs);
            cCredito = round2(cCredito + c.creditoFiscalBs);
            cRetIvaPracticada = round2(cRetIvaPracticada + c.retencionIvaPracticadaBs);
            cRetIslrPracticada = round2(cRetIslrPracticada + c.retencionIslrPracticadaBs);
        });

        // Excedente de crédito fiscal del mes anterior (persistido en Firestore contabilidad_saldos)
        const saldoGuardado = state.saldosPeriodos[periodoKey];
        let excedenteAnterior = saldoGuardado && saldoGuardado.excedenteCreditoAnteriorBs !== undefined
            ? round2(parseNum(saldoGuardado.excedenteCreditoAnteriorBs))
            : null;
        if (excedenteAnterior === null) {
            // Intentar sugerir del mes inmediatamente anterior si existe calculado
            const mesInt = parseInt(mesTarget, 10);
            const prevMes = mesInt === 1 ? 12 : mesInt - 1;
            const prevAnio = mesInt === 1 ? anioTarget - 1 : anioTarget;
            const prevKey = `${prevAnio}-${String(prevMes).padStart(2, '0')}`;
            const prevSaldo = state.saldosPeriodos[prevKey];
            excedenteAnterior = prevSaldo && prevSaldo.excedenteSiguienteCalculadoBs !== undefined
                ? round2(parseNum(prevSaldo.excedenteSiguienteCalculadoBs))
                : 0;
        }

        const totalRetencionesIva = round2(retIvaConPdf + retIvaPendPdf);
        const creditosTotalesMes = round2(cCredito + excedenteAnterior);
        const cuotaPreRetencion = round2(vDebito - creditosTotalesMes);

        // Con soporte firme (solo PDF archivado)
        const ivaNetoAPagarFirme = round2(Math.max(0, cuotaPreRetencion - retIvaConPdf));
        const excedenteATrasladarFirme = cuotaPreRetencion < 0
            ? round2(Math.abs(cuotaPreRetencion) + retIvaConPdf)
            : round2(Math.max(0, retIvaConPdf - cuotaPreRetencion));

        // Proyectado (incluyendo retenciones pendientes de PDF)
        const ivaNetoAPagarProy = round2(Math.max(0, cuotaPreRetencion - totalRetencionesIva));
        const excedenteATrasladarProy = cuotaPreRetencion < 0
            ? round2(Math.abs(cuotaPreRetencion) + totalRetencionesIva)
            : round2(Math.max(0, totalRetencionesIva - cuotaPreRetencion));

        // Impuesto Municipal (0 si no aplica patente municipal activa)
        const aplicaMuni = state.perfilFiscal?.aplicaImpuestoMunicipal === true;
        const ingresosBrutosFiscalesMes = round2(vBase + vExentas);
        const alicuotaMuni = aplicaMuni ? Number(paramMes.alicuotaMunicipal ?? 0) : 0;
        const estimadoMunicipalBs = aplicaMuni ? round2(ingresosBrutosFiscalesMes * (alicuotaMuni / 100)) : 0;

        // Proyección Acumulada ISLR Anual (Tarifa N° 2 Dinámica)
        const mesMaxNum = parseInt(mesTarget, 10);
        const ventasAnio = obtenerVentasFiscalesFiltradas(anioTarget, null)
            .filter(v => !v.esAnulada && v.fechaInfo.month <= mesMaxNum);
        const comprasAnio = obtenerComprasFiscalesFiltradas(anioTarget, null)
            .filter(c => c.fechaInfo.month <= mesMaxNum);

        let islrIngresosBrutos = 0;
        let islrRetencionesSufridas = 0;
        ventasAnio.forEach(v => {
            islrIngresosBrutos = round2(islrIngresosBrutos + v.baseImponibleBs + v.exentoBs);
            islrRetencionesSufridas = round2(islrRetencionesSufridas + (v.retencion.islrRetenidoBs || 0));
        });

        let islrCostoVentas = 0;
        let islrGastosDeducibles = 0;
        comprasAnio.forEach(c => {
            const montoDeducible = round2(c.baseImponibleBs + c.montoExentoBs);
            if (c.categoriaIslr === 'Costo de Mercancía / Repuestos' || c.categoriaIslr === 'Fletes Facturados') {
                islrCostoVentas = round2(islrCostoVentas + montoDeducible);
            } else {
                islrGastosDeducibles = round2(islrGastosDeducibles + montoDeducible);
            }
        });

        const rentaNetaGravableBs = round2(islrIngresosBrutos - islrCostoVentas - islrGastosDeducibles);
        const valorUT = Math.max(0.01, parseNum(paramMes.valorUT || state.parametros.valorUT || 43));
        const rentaNetaUT = rentaNetaGravableBs > 0 ? round2(rentaNetaGravableBs / valorUT) : 0;

        const tramos = Array.isArray(paramMes.tramosIslrTarifa2) && paramMes.tramosIslrTarifa2.length > 0
            ? paramMes.tramosIslrTarifa2
            : DEFAULT_TRAMOS_ISLR;

        let tramoAplicado = tramos[tramos.length - 1];
        for (const t of tramos) {
            if (t.hastaUT === null || t.hastaUT === undefined || rentaNetaUT <= Number(t.hastaUT)) {
                tramoAplicado = t;
                break;
            }
        }

        const tasaTramo = parseNum(tramoAplicado?.tasa || 15);
        const sustraendoUT = parseNum(tramoAplicado?.sustraendoUT || 0);
        const islrBrutoUT = rentaNetaUT > 0 ? Math.max(0, round2((rentaNetaUT * (tasaTramo / 100)) - sustraendoUT)) : 0;
        const islrBrutoBs = round2(islrBrutoUT * valorUT);
        const islrEstimadoNetoBs = round2(Math.max(0, islrBrutoBs - islrRetencionesSufridas));

        // Comparativa gastos no fiscales del mes (para consejo de deducibilidad ISLR)
        const gerencialMes = calcularControlGerencialMes(anioTarget, mesTarget);
        const egresosOperativosSinSoporteBs = Math.max(0, round2(gerencialMes.egresosTotalesBs - (cBase + cExentas)));

        return {
            periodoKey,
            paramMes,
            ventas,
            compras,
            iva: {
                ventasGravadasBaseBs: vBase,
                debitoFiscalBs: vDebito,
                ventasExentasBs: vExentas,
                totalVentasConIvaBs: vTotalConIva,
                comprasGravadasBaseBs: cBase,
                creditoFiscalBs: cCredito,
                comprasExentasBs: cExentas,
                totalComprasConIvaBs: cTotalConIva,
                excedenteAnteriorBs: excedenteAnterior,
                retIvaConPdfBs: retIvaConPdf,
                retIvaPendPdfBs: retIvaPendPdf,
                totalRetencionesIvaBs: totalRetencionesIva,
                facturasPendientesPdf,
                ivaNetoAPagarFirmeBs: ivaNetoAPagarFirme,
                excedenteATrasladarFirmeBs: excedenteATrasladarFirme,
                ivaNetoAPagarProyBs: ivaNetoAPagarProy,
                excedenteATrasladarProyBs: excedenteATrasladarProy
            },
            municipal: {
                ingresosBrutosBs: ingresosBrutosFiscalesMes,
                alicuota: alicuotaMuni,
                estimadoBs: estimadoMunicipalBs
            },
            retPracticadasYIgtf: {
                igtfPercibidoBs: vIgtf,
                retIvaPracticadaBs: cRetIvaPracticada,
                retIslrPracticadaBs: cRetIslrPracticada,
                retIslrSufridaMesBs: retIslrSufridoMes
            },
            islrAnual: {
                ingresosBrutosBs: islrIngresosBrutos,
                costoVentasBs: islrCostoVentas,
                gastosDeduciblesBs: islrGastosDeducibles,
                rentaNetaGravableBs,
                valorUT,
                rentaNetaUT,
                tramoAplicado,
                tasaTramo,
                sustraendoUT,
                islrBrutoUT,
                islrBrutoBs,
                retencionesSufridasBs: islrRetencionesSufridas,
                islrEstimadoNetoBs
            },
            auditoria: {
                erroresCount,
                advertenciasCount
            },
            deducibilidad: {
                gastosConFacturaBs: round2(cBase + cExentas),
                gastosSinFacturaEstimadosBs: egresosOperativosSinSoporteBs,
                impactoIslrPotencialBs: round2(egresosOperativosSinSoporteBs * (tasaTramo / 100))
            }
        };
    }

    // =====================================================================
    // 📈 CONTROL GERENCIAL INTERNO AISLADO (BLOQUE 2)
    // =====================================================================
    function calcularControlGerencialMes(anioTarget, mesTarget) {
        const cutoff = state.perfilFiscal.fechaInicioContabilidad || '2027-01-01';
        const cutoffYear = parseInt(cutoff.slice(0, 4), 10) || 2027;
        const mesNum = parseInt(mesTarget, 10);
        const tasaBCV = state.tasaBCVViva > 1 ? state.tasaBCVViva : (window.tasaVivaBCV || 1);
        const tasaEUR = state.tasaEURViva > 10 ? state.tasaEURViva : (tasaBCV * 1.08);

        const enPeriodo = (fechaRaw, ts) => {
            const f = parseFechaContable(fechaRaw, ts);
            if (!f) return null;
            if (anioTarget >= cutoffYear && f.iso < cutoff) return null;
            if (f.year !== anioTarget || f.month !== mesNum) return null;
            return f;
        };

        // 1. Ingresos Operativos (Facturas fiscales + N/E + Pedidos no vinculados a facturas)
        let ingresosFiscalesUSD = 0, ingresosFiscalesBs = 0, countFiscales = 0;
        let ingresosNEUSD = 0, ingresosNEBs = 0, countNE = 0;
        const pedidosVinculadosIds = new Set();
        const facturasNroSet = new Set();

        state.facturasList.forEach(fac => {
            if (String(fac.estatusComercial || '').toLowerCase() === 'anulada') return;
            const f = enPeriodo(fac.fechaEmision || fac.fecha || fac.fechaFacturacion, fac.timestamp);
            if (!f) return;
            if (fac.pedidoId) pedidosVinculadosIds.add(fac.pedidoId);
            if (fac.nro) facturasNroSet.add(normalizarNroFactura(fac.nro));

            const tasaRes = resolverTasaBsFactura(fac, f);
            const moneda = String(fac.moneda || 'USD').toUpperCase();
            const montoTotalBsFallback = parseNum(fac.totalConIvaBs) || round2(parseNum(fac.baseImponibleBs) + parseNum(fac.debitoFiscalBs) + parseNum(fac.exentoBs));
            const montoNom = (moneda === 'VES' || moneda === 'BS')
                ? (montoTotalBsFallback || parseNum(fac.total))
                : (parseNum(fac.total) || (tasaRes.tasa > 0 ? montoTotalBsFallback / tasaRes.tasa : 0));
            let montoBs = 0, montoUSD = 0;

            if (moneda === 'VES' || moneda === 'BS') {
                montoBs = montoNom;
                const tasaDocVes = parseNum(fac.tasaBcvFiscal || fac.tasaBCV || fac.tasa);
                const histUsd = (state.tasasHistoricasMap[f.iso]?.usd > 1 ? state.tasasHistoricasMap[f.iso].usd : 0)
                    || (tasaDocVes > 1 ? tasaDocVes : 0)
                    || (tasaBCV > 1 ? tasaBCV : 0);
                montoUSD = histUsd > 0 ? montoBs / histUsd : 0;
            } else if (moneda === 'EUR') {
                montoBs = montoNom * (tasaRes.tasa || tasaEUR);
                montoUSD = tasaBCV > 0 ? montoBs / tasaBCV : montoNom * 1.08;
            } else {
                montoUSD = montoNom;
                montoBs = montoNom * (tasaRes.tasa || tasaBCV);
            }

            if (esFacturaFiscalOficial(fac)) {
                ingresosFiscalesUSD += montoUSD;
                ingresosFiscalesBs += montoBs;
                countFiscales++;
            } else {
                ingresosNEUSD += montoUSD;
                ingresosNEBs += montoBs;
                countNE++;
            }
        });

        let ingresosPedidosSinFacUSD = 0, ingresosPedidosSinFacBs = 0, countPedidosSinFac = 0;
        state.pedidosList.forEach(ped => {
            const est = String(ped.estado || '').toLowerCase();
            if (est === 'cancelado' || est === 'anulado') return;
            if (ped.cliente && ped.cliente.includes('RUTA MAESTRA MULTIPARADA')) return;
            const f = enPeriodo(ped.fecha, ped.timestamp);
            if (!f) return;
            if (pedidosVinculadosIds.has(ped.id) || (ped.facturaDocId && ped.facturado)) return;
            if (ped.notaEntregaNro && facturasNroSet.has(normalizarNroFactura(ped.notaEntregaNro))) return;

            const usd = parseNum(ped.total);
            const tHist = state.tasasHistoricasMap[f.iso]?.usd || tasaBCV;
            ingresosPedidosSinFacUSD += usd;
            ingresosPedidosSinFacBs += usd * tHist;
            countPedidosSinFac++;
        });

        // 2. Costos reales y comisiones en Reventas
        let revVentasUSD = 0, revCostoUSD = 0, revGastosUSD = 0, revComisionUSD = 0, revNetaUSD = 0, revCount = 0;
        let revCostoBs = 0, revGastosBs = 0;
        state.reventasList.forEach(rev => {
            const f = enPeriodo(rev.fecha, rev.timestamp);
            if (!f) return;
            const t = parseNum(rev.tasaCambioVES) || state.tasasHistoricasMap[f.iso]?.usd || tasaBCV;
            const v = parseNum(rev.ventaUSD);
            const c = parseNum(rev.costoUSD);
            const g = parseNum(rev.gastosUSD);
            const com = parseNum(rev.comisionTerceroUSD);
            const net = parseNum(rev.gananciaNetaUSD);
            revVentasUSD += v;
            revCostoUSD += c;
            revGastosUSD += g;
            revComisionUSD += com;
            revNetaUSD += net;
            revCostoBs += c * t;
            revGastosBs += g * t;
            revCount++;
        });

        // 3. Importaciones (Landed Cost)
        let impTotalUSD = 0, impFobUSD = 0, impGastosUSD = 0, impCount = 0;
        state.importacionesList.forEach(imp => {
            const f = enPeriodo(imp.fecha, imp.timestamp);
            if (!f) return;
            impTotalUSD += parseNum(imp.landedTotal);
            impFobUSD += parseNum(imp.fobTotal);
            impGastosUSD += parseNum(imp.totalGastos);
            impCount++;
        });

        // 4. Liquidaciones Motorizados (USD/Bs) vs Chofer Ejecutivo (EUR/Bs)
        let motUSD = 0, motBs = 0, motCount = 0;
        let ejEUR = 0, ejUSD = 0, ejBs = 0, ejCount = 0;
        const detalleLiquidaciones = [];

        state.liquidacionesList.forEach(liq => {
            const f = enPeriodo(liq.fecha, liq.timestamp);
            if (!f) return;
            const netEUR = parseNum(liq.totalNetoEUR);
            const netUSD = parseNum(liq.totalNetoUSD ?? (liq.moneda !== 'EUR' ? liq.total : 0));
            const netVES = parseNum(liq.totalNetoVES) || ((netEUR * (parseNum(liq.tasaEURBCV) || tasaEUR)) + (netUSD * (parseNum(liq.tasaBCV) || tasaBCV)));
            const esEj = netEUR > 0 || liq.moneda === 'EUR' || parseNum(liq.subtotalTarifasEUR) > 0;

            if (esEj) {
                ejEUR += netEUR;
                ejUSD += netUSD;
                ejBs += netVES;
                ejCount++;
            } else {
                motUSD += netUSD;
                motBs += netVES;
                motCount++;
            }
            detalleLiquidaciones.push({ ...liq, fechaIso: f.iso, esEj, netEUR, netUSD, netVES });
        });

        // 5. Otros egresos en cuentas_pagar (excluyendo duplicados de liquidacionId)
        let cxpOtrosUSD = 0, cxpOtrosBs = 0, cxpCount = 0;
        state.cuentasPagarList.forEach(cxp => {
            if (cxp.liquidacionId) return; // ya contabilizado en liquidaciones_motorizados
            const f = enPeriodo(cxp.fecha, cxp.timestamp);
            if (!f) return;
            const mon = String(cxp.moneda || 'USD').toUpperCase();
            const m = parseNum(cxp.monto);
            const t = parseNum(cxp.tasa) || state.tasasHistoricasMap[f.iso]?.usd || tasaBCV;
            let u = m, b = m * t;
            if (mon === 'VES' || mon === 'BS') {
                b = m;
                u = t > 0 ? m / t : 0;
            } else if (mon === 'EUR') {
                const tE = t > 10 ? t : tasaEUR;
                b = m * tE;
                u = tasaBCV > 0 ? b / tasaBCV : m * 1.08;
            }
            cxpOtrosUSD += u;
            cxpOtrosBs += b;
            cxpCount++;
        });

        const totalIngresosOpUSD = round2(ingresosFiscalesUSD + ingresosNEUSD + ingresosPedidosSinFacUSD);
        const totalIngresosOpBs = round2(ingresosFiscalesBs + ingresosNEBs + ingresosPedidosSinFacBs);

        const ejEquivUSD = tasaBCV > 0 ? round2(ejBs / tasaBCV) : round2(ejEUR * 1.08 + ejUSD);
        const egresosTotalesUSD = round2(revCostoUSD + revGastosUSD + revComisionUSD + impTotalUSD + motUSD + ejEquivUSD + cxpOtrosUSD);
        const egresosTotalesBs = round2(revCostoBs + revGastosBs + (revComisionUSD * tasaBCV) + (impTotalUSD * tasaBCV) + motBs + ejBs + cxpOtrosBs);

        const margenNetoUSD = round2(totalIngresosOpUSD - egresosTotalesUSD);
        const margenNetoBs = round2(totalIngresosOpBs - egresosTotalesBs);
        const margenPct = totalIngresosOpUSD > 0 ? round2((margenNetoUSD / totalIngresosOpUSD) * 100) : 0;

        return {
            ingresosFiscalesUSD: round2(ingresosFiscalesUSD),
            ingresosFiscalesBs: round2(ingresosFiscalesBs),
            countFiscales,
            ingresosNEUSD: round2(ingresosNEUSD),
            ingresosNEBs: round2(ingresosNEBs),
            countNE,
            ingresosPedidosSinFacUSD: round2(ingresosPedidosSinFacUSD),
            ingresosPedidosSinFacBs: round2(ingresosPedidosSinFacBs),
            countPedidosSinFac,
            totalIngresosOpUSD,
            totalIngresosOpBs,
            revVentasUSD: round2(revVentasUSD),
            revCostoUSD: round2(revCostoUSD),
            revGastosUSD: round2(revGastosUSD),
            revComisionUSD: round2(revComisionUSD),
            revNetaUSD: round2(revNetaUSD),
            revCount,
            impTotalUSD: round2(impTotalUSD),
            impFobUSD: round2(impFobUSD),
            impGastosUSD: round2(impGastosUSD),
            impCount,
            motUSD: round2(motUSD),
            motBs: round2(motBs),
            motCount,
            ejEUR: round2(ejEUR),
            ejUSD: round2(ejUSD),
            ejBs: round2(ejBs),
            ejCount,
            cxpOtrosUSD: round2(cxpOtrosUSD),
            cxpOtrosBs: round2(cxpOtrosBs),
            cxpCount,
            egresosTotalesUSD,
            egresosTotalesBs,
            margenNetoUSD,
            margenNetoBs,
            margenPct,
            detalleLiquidaciones
        };
    }

    // =====================================================================
    // 📅 CALENDARIO DE VENCIMIENTOS SENIAT 2027+ (BLOQUE 6)
    // =====================================================================
    function construirObligacionesOrdinario(anioTarget) {
        const list = [];
        const p = state.parametros || DEFAULT_PARAMETROS_TRIBUTARIOS;
        const aplicaMuni = state.perfilFiscal?.aplicaImpuestoMunicipal === true;
        const diaIva = Math.min(28, Math.max(1, parseInt(p.diaLimiteIvaOrdinario || 15, 10)));
        const diaIslr = Math.min(28, Math.max(1, parseInt(p.diaLimiteRetIslr || 10, 10)));
        const diaMuni = Math.min(28, Math.max(1, parseInt(p.diaLimiteMunicipal || 15, 10)));

        // Definitiva ISLR ejercicio anterior (vence 31 de marzo del año calendario actual)
        list.push({
            id: `${anioTarget}-islr-anual-prev`,
            tipo: 'ISLR_ANUAL',
            titulo: `Declaración Definitiva ISLR (Ejercicio ${anioTarget - 1})`,
            periodoMes: '12',
            periodoAnio: anioTarget - 1,
            periodoLabel: `Ejercicio ${anioTarget - 1}`,
            ventanaTexto: `Hasta el 31 de Marzo ${anioTarget}`,
            fechaVencimiento: `${anioTarget}-03-31`,
            declarado: false,
            fechaDeclaracion: '',
            nroPlanilla: '',
            nota: 'Formulario DPJ-99026 en Portal SENIAT',
            origen: 'ordinario'
        });

        // Recordatorio Mercantil Anual (Cláusulas 12ª y 18ª Acta Constitutiva)
        list.push({
            id: `${anioTarget}-registro-mercantil`,
            tipo: 'REGISTRO_MERCANTIL',
            titulo: `Asamblea Ordinaria y Depósito de Balance + Informe Comisario (Ejercicio ${anioTarget - 1})`,
            periodoMes: '12',
            periodoAnio: anioTarget - 1,
            periodoLabel: `Ejercicio ${anioTarget - 1}`,
            ventanaTexto: `Hasta el 31 de Marzo ${anioTarget}`,
            fechaVencimiento: `${anioTarget}-03-31`,
            declarado: false,
            fechaDeclaracion: '',
            nroPlanilla: '',
            nota: 'Cláusulas 12ª y 18ª — Registro Mercantil Primero del Distrito Capital (10 días tras aprobación)',
            origen: 'ordinario'
        });

        for (let m = 1; m <= 12; m++) {
            const mesStr = String(m).padStart(2, '0');
            const sigMes = m === 12 ? 1 : m + 1;
            const sigAnio = m === 12 ? anioTarget + 1 : anioTarget;
            const sigMesStr = String(sigMes).padStart(2, '0');
            const sigMesNombre = MESES_NOMBRE[sigMes - 1];
            const perLabel = `${MESES_NOMBRE[m - 1]} ${anioTarget}`;

            // 1. Retenciones ISLR practicadas (primeros 10 días continuos del mes siguiente)
            list.push({
                id: `${anioTarget}-${mesStr}-ret-islr`,
                tipo: 'RET_ISLR',
                titulo: `Enteramiento Retenciones ISLR (${perLabel})`,
                periodoMes: mesStr,
                periodoAnio: anioTarget,
                periodoLabel: perLabel,
                ventanaTexto: `Primeros ${diaIslr} días continuos de ${sigMesNombre} ${sigAnio} (si hubo retenciones)`,
                fechaVencimiento: `${sigAnio}-${sigMesStr}-${String(diaIslr).padStart(2, '0')}`,
                declarado: false,
                fechaDeclaracion: '',
                nroPlanilla: '',
                nota: 'Aplica si practicaste retenciones de ISLR a terceros en el mes',
                origen: 'ordinario'
            });

            // 2. IVA Mensual Ordinario (del 1 al 15 del mes siguiente)
            list.push({
                id: `${anioTarget}-${mesStr}-iva`,
                tipo: 'IVA',
                titulo: `Declaración y Pago IVA Mensual (${perLabel})`,
                periodoMes: mesStr,
                periodoAnio: anioTarget,
                periodoLabel: perLabel,
                ventanaTexto: `Del 01 al ${String(diaIva).padStart(2, '0')} de ${sigMesNombre} ${sigAnio}`,
                fechaVencimiento: `${sigAnio}-${sigMesStr}-${String(diaIva).padStart(2, '0')}`,
                declarado: false,
                fechaDeclaracion: '',
                nroPlanilla: '',
                nota: 'Forma 00030 - Contribuyente Ordinario',
                origen: 'ordinario'
            });

            // 3. Impuesto Municipal (Patente Actividades Económicas — solo si aplicaImpuestoMunicipal está activo)
            if (aplicaMuni) {
                list.push({
                    id: `${anioTarget}-${mesStr}-municipal`,
                    tipo: 'MUNICIPAL',
                    titulo: `Impuesto Municipal / Patente (${perLabel})`,
                    periodoMes: mesStr,
                    periodoAnio: anioTarget,
                    periodoLabel: perLabel,
                    ventanaTexto: `Hasta el ${String(diaMuni).padStart(2, '0')} de ${sigMesNombre} ${sigAnio}`,
                    fechaVencimiento: `${sigAnio}-${sigMesStr}-${String(diaMuni).padStart(2, '0')}`,
                    declarado: false,
                    fechaDeclaracion: '',
                    nroPlanilla: '',
                    nota: 'Alcaldía / Dirección de Hacienda Municipal',
                    origen: 'ordinario'
                });
            }
        }

        // Definitiva ISLR del propio ejercicio (vence 31 de marzo del año siguiente)
        list.push({
            id: `${anioTarget}-islr-anual-cierre`,
            tipo: 'ISLR_ANUAL',
            titulo: `Declaración Definitiva ISLR (Ejercicio ${anioTarget})`,
            periodoMes: '12',
            periodoAnio: anioTarget,
            periodoLabel: `Ejercicio ${anioTarget}`,
            ventanaTexto: `Hasta el 31 de Marzo ${anioTarget + 1}`,
            fechaVencimiento: `${anioTarget + 1}-03-31`,
            declarado: false,
            fechaDeclaracion: '',
            nroPlanilla: '',
            nota: 'Cierre fiscal 31/12 — Plazo legal 3 meses posteriores',
            origen: 'ordinario'
        });

        list.sort((a, b) => a.fechaVencimiento.localeCompare(b.fechaVencimiento));
        return list;
    }

    async function asegurarCalendarioAnio(anioTarget, forzarRegenerar = false) {
        const anioKey = String(anioTarget);
        const aplicaMuni = state.perfilFiscal?.aplicaImpuestoMunicipal === true;
        if (!forzarRegenerar && state.obligacionesPorAnio[anioKey]) {
            const listaActual = state.obligacionesPorAnio[anioKey];
            if (!aplicaMuni) {
                const filtrada = listaActual.filter(o => o.tipo !== 'MUNICIPAL' || o.declarado);
                state.obligacionesPorAnio[anioKey] = filtrada;
                return filtrada;
            }
            return listaActual;
        }
        try {
            const docSnap = await getDoc(doc(db, 'obligaciones_fiscales', anioKey));
            const baseGeneradas = construirObligacionesOrdinario(anioTarget);

            if (docSnap.exists() && !forzarRegenerar) {
                const data = docSnap.data();
                const existentesRaw = Array.isArray(data.obligaciones) ? data.obligaciones : [];
                // Si no aplica impuesto municipal, filtrar automáticamente obligaciones MUNICIPAL no declaradas
                const existentes = aplicaMuni
                    ? existentesRaw
                    : existentesRaw.filter(o => o.tipo !== 'MUNICIPAL' || o.declarado);
                // Sincronizar nuevas o fechas límite si no han sido declaradas y son de origen ordinario
                const mapExist = new Map(existentes.map(o => [o.id, o]));
                const combinadas = [...existentes];

                baseGeneradas.forEach(gen => {
                    if (!mapExist.has(gen.id)) {
                        combinadas.push(gen);
                    } else {
                        const ex = mapExist.get(gen.id);
                        if (!ex.declarado && ex.origen !== 'spe_providencia') {
                            ex.fechaVencimiento = gen.fechaVencimiento;
                            ex.ventanaTexto = gen.ventanaTexto;
                            if (gen.titulo) ex.titulo = gen.titulo;
                            if (gen.nota) ex.nota = gen.nota;
                        }
                    }
                });
                combinadas.sort((a, b) => String(a.fechaVencimiento || '').localeCompare(String(b.fechaVencimiento || '')));
                state.obligacionesPorAnio[anioKey] = combinadas;
                return combinadas;
            }

            // Si regeneramos manualmente, conservar las ya declaradas y fechas SPE importadas
            let prevList = [];
            if (docSnap.exists()) {
                prevList = Array.isArray(docSnap.data().obligaciones) ? docSnap.data().obligaciones : [];
            }
            const prevMap = new Map(prevList.map(o => [o.id, o]));
            const merged = baseGeneradas.map(gen => {
                const prev = prevMap.get(gen.id);
                if (prev && prev.declarado) return { ...gen, declarado: true, fechaDeclaracion: prev.fechaDeclaracion || '', nroPlanilla: prev.nroPlanilla || '', nota: prev.nota || gen.nota };
                return gen;
            });
            prevList.forEach(p => {
                if (p.origen === 'spe_providencia' && !merged.some(x => x.id === p.id)) {
                    merged.push(p);
                } else if (p.tipo === 'MUNICIPAL' && p.declarado && !merged.some(x => x.id === p.id)) {
                    merged.push(p);
                }
            });
            merged.sort((a, b) => String(a.fechaVencimiento || '').localeCompare(String(b.fechaVencimiento || '')));
            state.obligacionesPorAnio[anioKey] = merged;

            if (auth?.currentUser) {
                await setDoc(doc(db, 'obligaciones_fiscales', anioKey), {
                    anio: anioTarget,
                    condicionSeniat: state.perfilFiscal.condicionSeniat || 'ordinario',
                    terminalRif: state.perfilFiscal.terminalRif || '8',
                    aplicaImpuestoMunicipal: aplicaMuni,
                    obligaciones: merged,
                    actualizadoEn: new Date().toISOString()
                }, { merge: true }).catch(() => {});
            }
            return merged;
        } catch (err) {
            console.warn('[Contabilidad] Error cargando calendario fiscal:', err?.message);
            const fallback = construirObligacionesOrdinario(anioTarget);
            state.obligacionesPorAnio[anioKey] = fallback;
            return fallback;
        }
    }

    function obtenerEstadoSemaforoObligacion(ob) {
        if (ob.declarado) {
            return {
                codigo: 'declarado',
                emoji: '🟢',
                label: 'Declarado',
                bg: '#f0fdf4',
                border: '#86efac',
                badgeBg: '#dcfce7',
                badgeText: '#166534'
            };
        }
        const hoy = fechaHoyISO();
        const dias = diasEntreISO(hoy, ob.fechaVencimiento);
        if (dias < 0) {
            return {
                codigo: 'vencido',
                emoji: '🔴',
                label: `Vencido (${Math.abs(dias)}d)`,
                dias,
                bg: '#fef2f2',
                border: '#fca5a5',
                badgeBg: '#fee2e2',
                badgeText: '#991b1b'
            };
        }
        if (dias === 0) {
            return {
                codigo: 'hoy',
                emoji: '🔴',
                label: 'Vence Hoy',
                dias,
                bg: '#fef2f2',
                border: '#fca5a5',
                badgeBg: '#fee2e2',
                badgeText: '#991b1b'
            };
        }
        if (dias === 1) {
            return {
                codigo: 'manana',
                emoji: '🔴',
                label: 'Vence Mañana',
                dias,
                bg: '#fef2f2',
                border: '#fca5a5',
                badgeBg: '#fee2e2',
                badgeText: '#991b1b'
            };
        }
        if (dias <= 5) {
            return {
                codigo: 'proximo',
                emoji: '🟡',
                label: `Próximo a vencer (${dias}d)`,
                dias,
                bg: '#fffbeb',
                border: '#fcd34d',
                badgeBg: '#fef3c7',
                badgeText: '#92400e'
            };
        }
        return {
            codigo: 'futuro',
            emoji: '🔵',
            label: `Faltan ${dias} días`,
            dias,
            bg: '#f8fafc',
            border: '#cbd5e1',
            badgeBg: '#e0f2fe',
            badgeText: '#075985'
        };
    }

    // =====================================================================
    // 🔔 INTEGRACIÓN CON CAMPANA SUPERIOR DE NOTIFICACIONES
    // =====================================================================
    window.obtenerAlertasTributariasCampana = function() {
        const alertas = [];
        const hoy = fechaHoyISO();
        const aplicaMuni = state.perfilFiscal.aplicaImpuestoMunicipal === true;
        const aniosRevisar = new Set([2027, state.anio, new Date().getFullYear(), new Date().getFullYear() + 1]);

        aniosRevisar.forEach(yr => {
            const lista = state.obligacionesPorAnio[String(yr)] || [];
            lista.forEach(ob => {
                if (ob.declarado) return;
                if (!aplicaMuni && ob.tipo === 'MUNICIPAL') return;
                const dias = diasEntreISO(hoy, ob.fechaVencimiento);
                if (dias <= 5) {
                    const vencido = dias < 0;
                    const urgente = dias <= 1;
                    alertas.push({
                        tipo: 'tributos',
                        titulo: ob.titulo,
                        subtitulo: ob.fechaVencimiento,
                        detalle: vencido
                            ? `<i class="fas fa-exclamation-circle mr-1"></i> Vencida hace ${Math.abs(dias)} día(s) (${ob.ventanaTexto})`
                            : (dias === 0 ? `<i class="fas fa-fire mr-1"></i> ¡Vence HOY! (${ob.ventanaTexto})`
                                : `<i class="fas fa-calendar-day mr-1"></i> Vence en ${dias} día${dias > 1 ? 's' : ''} (${ob.ventanaTexto})`),
                        detalleColor: (vencido || urgente) ? 'text-red-600 font-semibold' : 'text-amber-700 font-semibold',
                        badge: vencido ? 'Vencido' : (urgente ? (dias === 0 ? 'HOY' : 'Mañana') : `${dias}d`),
                        badgeClass: (vencido || urgente) ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800',
                        icon: 'fa-calendar-check',
                        iconColor: (vencido || urgente) ? 'text-red-600' : 'text-amber-600',
                        iconBg: (vencido || urgente) ? 'bg-red-50' : 'bg-amber-50',
                        bgHover: (vencido || urgente) ? 'hover:bg-red-50/60' : 'hover:bg-amber-50/60',
                        seccion: 'contabilidad',
                        subtabContabilidad: 'calendario'
                    });
                }
            });
        });

        // Recordatorio Radar Reforma y Gaceta Oficial
        const pendientesGaceta = state.alertasGaceta.filter(a => a.estado === 'Pendiente de Revisión');
        if (pendientesGaceta.length > 0) {
            alertas.push({
                tipo: 'tributos',
                titulo: `Gaceta Oficial (${pendientesGaceta.length} por revisar)`,
                subtitulo: pendientesGaceta[0].titulo || 'Radar Tributario',
                detalle: `<i class="fas fa-gavel mr-1"></i> Tienes novedades tributarias pendientes de revisión o aplicación`,
                detalleColor: 'text-purple-700 font-semibold',
                badge: 'Revisar',
                badgeClass: 'bg-purple-100 text-purple-800',
                icon: 'fa-gavel',
                iconColor: 'text-purple-600',
                iconBg: 'bg-purple-50',
                bgHover: 'hover:bg-purple-50/60',
                seccion: 'contabilidad',
                subtabContabilidad: 'radar'
            });
        }

        const ultimaConsultaTs = state.alertasGaceta[0]?.timestamp || 0;
        const diasSinEscaneo = ultimaConsultaTs > 0 ? Math.floor((Date.now() - ultimaConsultaTs) / 86400000) : 999;
        if (diasSinEscaneo > 7) {
            alertas.push({
                tipo: 'tributos',
                titulo: 'Radar Reforma & Gaceta IA',
                subtitulo: ultimaConsultaTs > 0 ? `Hace ${diasSinEscaneo} días` : 'Sin escaneos',
                detalle: `<i class="fas fa-search mr-1"></i> Han pasado más de 7 días sin revisar Gaceta Oficial / SENIAT`,
                detalleColor: 'text-blue-700 font-medium',
                badge: 'Chequear',
                badgeClass: 'bg-blue-100 text-blue-700',
                icon: 'fa-balance-scale',
                iconColor: 'text-blue-600',
                iconBg: 'bg-blue-50',
                bgHover: 'hover:bg-blue-50/60',
                seccion: 'contabilidad',
                subtabContabilidad: 'radar'
            });
        }

        return alertas;
    };

    window.inicializarAlertasContabilidadBackground = async function() {
        try {
            await cargarConfiguracionFiscal();
            const anioActualReal = Math.max(2027, new Date().getFullYear());
            await asegurarCalendarioAnio(2027);
            if (anioActualReal !== 2027) await asegurarCalendarioAnio(anioActualReal);
            const alertaSnap = await getDocs(collection(db, 'alertas_gaceta')).catch(() => ({ forEach: () => {} }));
            state.alertasGaceta = [];
            alertaSnap.forEach(d => state.alertasGaceta.push({ id: d.id, ...d.data() }));
            state.alertasGaceta.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
            if (typeof window.actualizarCentroAlertas === 'function') {
                window.actualizarCentroAlertas();
            }
        } catch (e) {
            console.warn('[Contabilidad] Aviso en precarga de alertas:', e?.message);
        }
    };

    // =====================================================================
    // 🎨 RENDERIZADO DE LAS 6 PESTAÑAS DEL MÓDULO
    // =====================================================================
    function renderHeaderPerfilYControles() {
        const badgeEl = document.getElementById('contab-perfil-badge');
        if (badgeEl) {
            const p = state.perfilFiscal;
            const condTxt = p.condicionSeniat === 'especial' ? 'Sujeto Pasivo Especial (SPE)' : 'Contribuyente Ordinario';
            const condColor = p.condicionSeniat === 'especial' ? '#7c3aed' : '#166534';
            const condBg = p.condicionSeniat === 'especial' ? '#f3e8ff' : '#dcfce7';
            badgeEl.innerHTML = `
                <span style="font-weight:700; color:#1e293b;">${esc(p.razonSocial)}</span>
                <span style="color:#64748b;">• RIF: <strong style="color:#385723;">${esc(p.rif)}</strong> (Terminal <strong>${esc(p.terminalRif)}</strong>)</span>
                <span style="background:${condBg}; color:${condColor}; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:800; border:1px solid ${condColor}33;">${condTxt}</span>
                <span style="background:#f1f5f9; color:#475569; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:700;">Inicio Formal: ${esc(p.fechaInicioContabilidad)}</span>
            `;
        }

        const selAnio = document.getElementById('contab-anio-select');
        const selMes = document.getElementById('contab-mes-select');
        if (selAnio && selAnio.value !== String(state.anio)) selAnio.value = String(state.anio);
        if (selMes && selMes.value !== String(state.mes)) selMes.value = String(state.mes);

        const bannerHist = document.getElementById('contab-banner-historico');
        if (bannerHist) {
            const cutoffYear = parseInt((state.perfilFiscal.fechaInicioContabilidad || '2027-01-01').slice(0, 4), 10) || 2027;
            if (state.anio < cutoffYear) {
                bannerHist.style.display = 'flex';
                bannerHist.innerHTML = `<i class="fas fa-history"></i> <span><strong>Consulta Histórica ${state.anio}:</strong> Estás viendo registros anteriores al arranque formal (<code>${esc(state.perfilFiscal.fechaInicioContabilidad)}</code>). Estos montos NO se suman al ejercicio fiscal 2027.</span>`;
            } else {
                bannerHist.style.display = 'none';
            }
        }
    }

    window.cambiarSubtabContabilidad = function(tabKey) {
        state.activeSubtab = tabKey || 'declarar';
        document.querySelectorAll('.contab-subtab-btn').forEach(btn => {
            const k = btn.getAttribute('data-contab-tab');
            const active = k === state.activeSubtab;
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
            btn.classList.toggle('active', active);
        });
        document.querySelectorAll('.contab-tabpanel').forEach(panel => {
            const k = panel.getAttribute('data-contab-panel');
            const active = k === state.activeSubtab;
            panel.hidden = !active;
            panel.classList.toggle('active', active);
            if (active) panel.setAttribute('tabindex', '0');
            else panel.removeAttribute('tabindex');
        });
        renderSubtabActiva();
    };

    window.alCambiarPeriodoContabilidad = async function() {
        const selAnio = document.getElementById('contab-anio-select');
        const selMes = document.getElementById('contab-mes-select');
        const nuevoAnio = parseInt(selAnio?.value || '2027', 10) || 2027;
        const nuevoMes = String(selMes?.value || '01').padStart(2, '0');
        state.anio = nuevoAnio;
        state.mes = nuevoMes;
        await asegurarCalendarioAnio(nuevoAnio);
        renderTodoContabilidad();
    };

    function renderTodoContabilidad() {
        renderHeaderPerfilYControles();
        renderSubtabActiva();
    }

    function renderSubtabActiva() {
        const resumen = calcularResumenFiscalMes(state.anio, state.mes);
        if (state.activeSubtab === 'declarar') renderTabDeclararYConsejos(resumen);
        else if (state.activeSubtab === 'ventas') renderTabLibroVentas(resumen);
        else if (state.activeSubtab === 'compras') renderTabLibroCompras(resumen);
        else if (state.activeSubtab === 'calendario') renderTabCalendario();
        else if (state.activeSubtab === 'radar') renderTabRadarGaceta();
        else if (state.activeSubtab === 'gerencial') renderTabControlGerencial();
    }

    // ---------------------------------------------------------------------
    // TAB 1: 🧾 LISTO PARA DECLARAR + CONSEJOS TRIBUTARIOS (BLOQUE 5)
    // ---------------------------------------------------------------------
    function filaCasillaHtml(label, montoBs, subtext = '', highlight = false, color = '#1e293b') {
        const valCopy = round2(montoBs).toFixed(2).replace('.', ',');
        return `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; padding:10px 12px; border-bottom:1px solid #f1f5f9; ${highlight ? 'background:#f0fdf4; border-radius:8px; border:1px solid #bbf7d0; margin-top:6px;' : ''}">
                <div style="min-width:0;">
                    <div style="font-size:13px; font-weight:${highlight ? '800' : '600'}; color:${highlight ? '#166534' : '#334155'};">${esc(label)}</div>
                    ${subtext ? `<div style="font-size:11px; color:#64748b;">${subtext}</div>` : ''}
                </div>
                <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
                    <strong style="font-family:'Roboto Mono', monospace; font-size:${highlight ? '15.5px' : '13.5px'}; color:${color};">${fmtBs(montoBs)}</strong>
                    <button type="button" class="btn-copy" onclick="window.copiarMontoContabilidad('${valCopy}', this)" title="Copiar monto (${valCopy})">
                        <i class="fas fa-copy"></i> Copiar
                    </button>
                </div>
            </div>
        `;
    }

    function renderTabDeclararYConsejos(resumen) {
        const mesNombre = MESES_NOMBRE[parseInt(state.mes, 10) - 1] || state.mes;
        const iva = resumen.iva;
        const mun = resumen.municipal;
        const ret = resumen.retPracticadasYIgtf;
        const islr = resumen.islrAnual;

        // 1. Declaración IVA
        const elIva = document.getElementById('contab-declarar-resumen-iva');
        if (elIva) {
            const tieneSaldoAPagar = iva.ivaNetoAPagarFirmeBs > 0;
            elIva.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
                    <div>
                        <h3 style="margin:0; color:#385723; font-family:'Oswald', sans-serif; font-size:18px;">
                            <i class="fas fa-file-invoice-dollar"></i> 1. Declaración Mensual de IVA — ${esc(mesNombre)} ${state.anio}
                        </h3>
                        <span style="font-size:11.5px; color:#64748b;">Portal SENIAT (Forma 00030 • Contribuyente ${state.perfilFiscal.condicionSeniat === 'especial' ? 'Especial' : 'Ordinario'}) • Alícuota General: ${resumen.paramMes.alicuotaIvaGeneral}%</span>
                    </div>
                    <span style="background:#eef3f0; color:#385723; border:1px solid #c3e6cb; padding:4px 10px; border-radius:999px; font-size:11px; font-weight:700;">
                        ${resumen.ventas.filter(v => !v.esAnulada).length} Fac. Fiscales • ${resumen.compras.length} Compras
                    </span>
                </div>

                ${filaCasillaHtml('Ventas Gravadas (Base Imponible)', iva.ventasGravadasBaseBs, 'Casilla Ventas Internas Gravadas')}
                ${filaCasillaHtml('Débito Fiscal (IVA Cobrado en Ventas)', iva.debitoFiscalBs, 'IVA generado por facturación fiscal')}
                ${filaCasillaHtml('Ventas Exentas / No Gravadas', iva.ventasExentasBs, 'Operaciones exentas del período')}
                ${filaCasillaHtml('Compras e Importaciones Gravadas (Base)', iva.comprasGravadasBaseBs, 'Solo compras nacionales + DUA con factura fiscal')}
                ${filaCasillaHtml('Crédito Fiscal (IVA Pagado en Compras)', iva.creditoFiscalBs, 'IVA deducible del período')}

                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; padding:10px 12px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; margin:8px 0;">
                    <div>
                        <label for="contab-excedente-anterior-input" style="font-size:13px; font-weight:700; color:#334155; display:block;">Excedente de Crédito Fiscal del Mes Anterior (Bs)</label>
                        <span style="font-size:11px; color:#64748b;">Se guarda por período en Firestore (<code>contabilidad_saldos/${esc(resumen.periodoKey)}</code>)</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px;">
                        <input type="number" step="0.01" min="0" id="contab-excedente-anterior-input" value="${iva.excedenteAnteriorBs.toFixed(2)}"
                            style="width:140px; padding:7px 10px; border:1.5px solid #cbd5e1; border-radius:6px; font-family:'Roboto Mono', monospace; font-weight:700; text-align:right; background:#fff;">
                        <button type="button" onclick="window.guardarExcedenteAnteriorPeriodo()" style="background:#385723; color:#fff; border:none; padding:8px 12px; border-radius:6px; font-size:12px; font-weight:700; cursor:pointer;">
                            <i class="fas fa-save"></i> Guardar
                        </button>
                    </div>
                </div>

                <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:10px 12px; margin:8px 0;">
                    <div style="font-size:12px; font-weight:800; color:#334155; margin-bottom:6px; text-transform:uppercase;">Desglose de Retenciones de IVA Recibidas de Clientes</div>
                    ${filaCasillaHtml('✅ Retenciones con Comprobante PDF Archivado', iva.retIvaConPdfBs, '100% deducibles en el portal SENIAT', false, '#166534')}
                    ${filaCasillaHtml('⏳ Retenciones Calculadas (Pendientes de PDF)', iva.retIvaPendPdfBs, `${iva.facturasPendientesPdf.length} factura(s) — exigir PDF antes de declarar`, false, '#b45309')}
                </div>

                ${tieneSaldoAPagar
                    ? filaCasillaHtml('💰 IVA NETO A PAGAR (CON SOPORTES ARCHIVADOS)', iva.ivaNetoAPagarFirmeBs,
                        iva.retIvaPendPdfBs > 0 ? `Si recibes los PDFs pendientes (${fmtBs(iva.retIvaPendPdfBs)}), el IVA bajaría a <strong>${fmtBs(iva.ivaNetoAPagarProyBs)}</strong>` : 'Monto firme listo para declarar en SENIAT',
                        true, '#b91c1c')
                    : filaCasillaHtml('🛡️ EXCEDENTE DE CRÉDITO FISCAL A TRASLADAR', iva.excedenteATrasladarFirmeBs,
                        iva.retIvaPendPdfBs > 0 ? `Proyectado con PDFs pendientes: <strong>${fmtBs(iva.excedenteATrasladarProyBs)}</strong>` : 'Saldo a favor trasladable al mes siguiente',
                        true, '#166534')}
            `;
        }

        // 2. Impuesto Municipal
        const elMun = document.getElementById('contab-declarar-municipal');
        if (elMun) {
            const aplicaMuni = state.perfilFiscal.aplicaImpuestoMunicipal === true;
            if (!aplicaMuni) {
                elMun.innerHTML = `
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                        <div>
                            <h3 style="margin:0 0 4px 0; color:#64748b; font-family:'Oswald', sans-serif; font-size:16px;">
                                <i class="fas fa-landmark"></i> 2. Impuesto Municipal
                            </h3>
                            <div style="font-size:12px; color:#64748b;">
                                No aplica actualmente (Operación a puerta cerrada sin Patente Municipal activa — activable en Perfil Fiscal)
                            </div>
                        </div>
                        <div style="text-align:right;">
                            <span style="background:#f1f5f9; color:#475569; border:1px solid #cbd5e1; padding:3px 10px; border-radius:999px; font-size:11px; font-weight:800;">Inactivo</span>
                            <div style="font-size:15px; font-weight:800; color:#64748b; margin-top:4px;">${fmtBs(0)}</div>
                        </div>
                    </div>
                `;
            } else {
                elMun.innerHTML = `
                    <h3 style="margin:0 0 8px 0; color:#1e40af; font-family:'Oswald', sans-serif; font-size:17px;">
                        <i class="fas fa-landmark"></i> 2. Impuesto Municipal (Patente Actividades Económicas)
                    </h3>
                    ${filaCasillaHtml('Ingresos Brutos Fiscales del Mes', mun.ingresosBrutosBs, 'Base Imponible + Ventas Exentas (solo facturas fiscales)')}
                    ${filaCasillaHtml(`Estimado Municipal (${mun.alicuota.toFixed(2)}%)`, mun.estimadoBs, 'Calculado con alícuota vigente en Parámetros Tributarios', true, '#1e40af')}
                `;
            }
        }

        // 3. Retenciones ISLR Practicadas / IGTF
        const elIgtf = document.getElementById('contab-declarar-islr-igtf-mes');
        if (elIgtf) {
            elIgtf.innerHTML = `
                <h3 style="margin:0 0 8px 0; color:#7c2d12; font-family:'Oswald', sans-serif; font-size:17px;">
                    <i class="fas fa-percentage"></i> 3. Retenciones ISLR Practicadas &amp; IGTF del Mes
                </h3>
                ${filaCasillaHtml('IGTF Percibido en Ventas Fiscales', ret.igtfPercibidoBs, `Alícuota IGTF configurada: ${resumen.paramMes.alicuotaIgtf}%`)}
                ${filaCasillaHtml('Retenciones de ISLR Practicadas a Terceros', ret.retIslrPracticadaBs, `Vence los primeros ${resumen.paramMes.diaLimiteRetIslr} días continuos del mes siguiente`)}
                ${filaCasillaHtml('Retenciones de IVA Practicadas (si aplica SPE)', ret.retIvaPracticadaBs, state.perfilFiscal.condicionSeniat === 'especial' ? 'Régimen SPE activo' : 'Actualmente Contribuyente Ordinario (0 habitual)')}
                ${filaCasillaHtml('Retenciones de ISLR Sufridas en el Mes', ret.retIslrSufridaMesBs, 'Acreditables contra ISLR anual')}
            `;
        }

        // 4. Proyección Acumulada ISLR Anual (Tarifa 2 Dinámica)
        const elIslr = document.getElementById('contab-declarar-islr-anual');
        if (elIslr) {
            const hastaTxt = islr.tramoAplicado?.hastaUT ? `Hasta ${islr.tramoAplicado.hastaUT} UT` : 'Más de 3.000 UT';
            elIslr.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
                    <div>
                        <h3 style="margin:0; color:#385723; font-family:'Oswald', sans-serif; font-size:18px;">
                            <i class="fas fa-chart-area"></i> 4. Proyección Acumulada ISLR Anual (Ejercicio ${state.anio} — Tarifa N° 2)
                        </h3>
                        <span style="font-size:11.5px; color:#64748b;">Acumulado desde ${state.anio >= 2027 ? esc(state.perfilFiscal.fechaInicioContabilidad) : `${state.anio}-01-01`} hasta ${esc(mesNombre)} ${state.anio} • UT vigente: ${fmtBs(islr.valorUT)}</span>
                    </div>
                    <span style="background:#fef3c7; color:#92400e; border:1px solid #fde68a; padding:4px 10px; border-radius:999px; font-size:11px; font-weight:800;">
                        Tramo: ${hastaTxt} (${islr.tasaTramo}% − Sust. ${islr.sustraendoUT} UT)
                    </span>
                </div>
                ${filaCasillaHtml('Ingresos Brutos Fiscales Acumulados', islr.ingresosBrutosBs, 'Base + Exentas de facturas fiscales activas')}
                ${filaCasillaHtml('(-) Costo de Ventas Fiscal Acumulado', islr.costoVentasBs, 'Compras / Importaciones DUA + Fletes facturados')}
                ${filaCasillaHtml('(-) Gastos Deducibles con Factura Fiscal', islr.gastosDeduciblesBs, 'Alquiler, servicios, honorarios y gastos con RIF + N° Control')}
                ${filaCasillaHtml('(=) Renta Neta Gravable Estimada', Math.max(0, islr.rentaNetaGravableBs), `Equivale a <strong>${fmtNum(islr.rentaNetaUT)} UT</strong>`, false, islr.rentaNetaGravableBs < 0 ? '#64748b' : '#0f172a')}
                ${filaCasillaHtml('(-) Retenciones de ISLR Sufridas Acumuladas', islr.retencionesSufridasBs, 'Descontadas del impuesto determinado')}
                ${filaCasillaHtml('🏛️ ISLR ESTIMADO DEL EJERCICIO (TARIFA N° 2)', islr.islrEstimadoNetoBs, `Impuesto bruto: ${fmtNum(islr.islrBrutoUT)} UT (${fmtBs(islr.islrBrutoBs)})`, true, '#385723')}
            `;
        }

        // 5. Panel Dinámico "💡 Consejos Tributarios y Acciones del Mes"
        renderConsejosTributarios(resumen);
    }

    function renderConsejosTributarios(resumen) {
        const cont = document.getElementById('contab-consejos-dinamicos');
        if (!cont) return;

        const consejos = [];
        const { iva, auditoria, deducibilidad } = resumen;

        // 1. Débito vs Crédito Fiscal
        if (iva.debitoFiscalBs > iva.creditoFiscalBs) {
            const brechaIva = round2(iva.debitoFiscalBs - iva.creditoFiscalBs);
            consejos.push({
                nivel: 'amber',
                icono: 'fa-balance-scale-right',
                titulo: 'Débito Fiscal superior al Crédito Fiscal',
                texto: `Tu Débito Fiscal (${fmtBs(iva.debitoFiscalBs)}) supera al Crédito Fiscal (${fmtBs(iva.creditoFiscalBs)}) por <strong>${fmtBs(brechaIva)}</strong>. Con tu excedente y retenciones archivadas, el IVA neto estimado a pagar es <strong>${fmtBs(iva.ivaNetoAPagarFirmeBs)}</strong>. Recuerda cargar todas las facturas fiscales de compras, nacionalizaciones/DUA, fletes o servicios antes del día <strong>${resumen.paramMes.diaLimiteIvaOrdinario}</strong>.`,
                accionTxt: 'Ir a Libro de Compras',
                accionFn: "window.cambiarSubtabContabilidad('compras')"
            });
        } else {
            consejos.push({
                nivel: 'green',
                icono: 'fa-shield-alt',
                titulo: 'Cobertura saludable de Crédito Fiscal',
                texto: `Tu Crédito Fiscal (${fmtBs(iva.creditoFiscalBs)}) + Excedente anterior (${fmtBs(iva.excedenteAnteriorBs)}) cubren el Débito Fiscal del mes. Trasladarás un excedente estimado de <strong>${fmtBs(iva.excedenteATrasladarFirmeBs)}</strong> al período siguiente.`,
                accionTxt: null
            });
        }

        // 2. Comprobantes de retención por reclamar
        if (iva.facturasPendientesPdf.length > 0) {
            const listado = iva.facturasPendientesPdf.slice(0, 4).map(v => `#${esc(v.nroFactura)} (${esc(v.cliente)})`).join(', ');
            const extra = iva.facturasPendientesPdf.length > 4 ? ` y ${iva.facturasPendientesPdf.length - 4} más` : '';
            consejos.push({
                nivel: 'amber',
                icono: 'fa-file-pdf',
                titulo: `${iva.facturasPendientesPdf.length} Comprobante(s) de Retención PDF por reclamar`,
                texto: `Tienes <strong>${fmtBs(iva.retIvaPendPdfBs)}</strong> en retenciones de IVA calculadas sin PDF archivado (${listado}${extra}). Exige el comprobante PDF a esos clientes antes de declarar, ya que el SENIAT solo permite rebajar retenciones respaldadas con comprobante recibido.`,
                accionTxt: 'Revisar en Libro de Ventas',
                accionFn: "window.cambiarSubtabContabilidad('ventas')"
            });
        }

        // 3. Errores de cuadre o datos faltantes en Libros
        if (auditoria.erroresCount > 0 || auditoria.advertenciasCount > 0) {
            consejos.push({
                nivel: auditoria.erroresCount > 0 ? 'red' : 'amber',
                icono: 'fa-exclamation-triangle',
                titulo: `Auditoría de Libros: ${auditoria.erroresCount} error(es) y ${auditoria.advertenciasCount} alerta(s)`,
                texto: `Se detectaron facturas con descuadre matemático, RIF inválido o falta de N° de Control / Tasa BCV. Corrígelos antes de generar tu declaración oficial.`,
                accionTxt: 'Corregir en Libro de Ventas',
                accionFn: "window.cambiarSubtabContabilidad('ventas')"
            });
        } else if (resumen.ventas.length > 0) {
            consejos.push({
                nivel: 'green',
                icono: 'fa-check-double',
                titulo: 'Libro de Ventas 100% cuadrado',
                texto: 'Todas las facturas fiscales del mes cumplen con la validación matemática, RIF y N° de Control según Providencia SNAT/2011/0071.',
                accionTxt: null
            });
        }

        // 4. Deducibilidad ISLR
        const totalCostosOperativos = round2(deducibilidad.gastosConFacturaBs + deducibilidad.gastosSinFacturaEstimadosBs);
        if (totalCostosOperativos > 0 && deducibilidad.gastosSinFacturaEstimadosBs > 0) {
            const pctSinSoporte = Math.round((deducibilidad.gastosSinFacturaEstimadosBs / totalCostosOperativos) * 100);
            consejos.push({
                nivel: pctSinSoporte >= 35 ? 'red' : 'blue',
                icono: 'fa-lightbulb',
                titulo: `Deducibilidad ISLR: ${pctSinSoporte}% de egresos operativos sin factura fiscal`,
                texto: `En este mes tienes <strong>${fmtBs(deducibilidad.gastosConFacturaBs)}</strong> en costos/gastos con factura fiscal vs. aprox. <strong>${fmtBs(deducibilidad.gastosSinFacturaEstimadosBs)}</strong> en egresos gerenciales sin soporte fiscal. Sin factura legal (RIF + N° Control), ese monto no es deducible y podría costarte hasta <strong>${fmtBs(deducibilidad.impactoIslrPotencialBs)}</strong> adicionales en ISLR (${resumen.islrAnual.tasaTramo}%).`,
                accionTxt: 'Registrar Factura de Compra',
                accionFn: "window.abrirModalCompraFiscal()"
            });
        }

        // 5. Alertas de Calendario y Radar Gaceta
        const hoy = fechaHoyISO();
        const aplicaMuni = state.perfilFiscal.aplicaImpuestoMunicipal === true;
        const obPendientes = (state.obligacionesPorAnio[String(state.anio)] || [])
            .filter(o => !o.declarado && (aplicaMuni || o.tipo !== 'MUNICIPAL'))
            .map(o => ({ ob: o, dias: diasEntreISO(hoy, o.fechaVencimiento) }))
            .sort((a, b) => a.dias - b.dias);
        if (obPendientes.length > 0) {
            const prox = obPendientes[0];
            const urg = prox.dias <= 5;
            consejos.push({
                nivel: prox.dias <= 1 ? 'red' : (urg ? 'amber' : 'blue'),
                icono: 'fa-calendar-alt',
                titulo: `Próximo Vencimiento: ${prox.ob.titulo}`,
                texto: prox.dias < 0
                    ? `⚠️ Venció hace <strong>${Math.abs(prox.dias)} día(s)</strong> (${prox.ob.fechaVencimiento}). Regulariza o marca como declarada si ya fue presentada.`
                    : `Vence el <strong>${prox.ob.fechaVencimiento}</strong> (${prox.dias === 0 ? 'HOY' : `en ${prox.dias} días`}) — ${prox.ob.ventanaTexto}.`,
                accionTxt: 'Ver Calendario SENIAT',
                accionFn: "window.cambiarSubtabContabilidad('calendario')"
            });
        }

        const pendientesGaceta = state.alertasGaceta.filter(a => a.estado === 'Pendiente de Revisión').length;
        const ultimaTs = state.alertasGaceta[0]?.timestamp || 0;
        const diasSinScan = ultimaTs ? Math.floor((Date.now() - ultimaTs) / 86400000) : 999;
        if (pendientesGaceta > 0 || diasSinScan > 7) {
            consejos.push({
                nivel: pendientesGaceta > 0 ? 'purple' : 'blue',
                icono: 'fa-gavel',
                titulo: pendientesGaceta > 0
                    ? `Radar Gaceta: ${pendientesGaceta} alerta(s) pendiente(s) de revisión`
                    : 'Radar de Reforma Tributaria: Escaneo recomendado',
                texto: pendientesGaceta > 0
                    ? 'Hay posibles cambios de Gaceta Oficial o SENIAT esperando tu aprobación antes de actualizar parámetros.'
                    : 'Han transcurrido más de 7 días desde la última verificación web de Gaceta Oficial / SENIAT.',
                accionTxt: 'Abrir Radar Gaceta IA',
                accionFn: "window.cambiarSubtabContabilidad('radar')"
            });
        }

        const paleta = {
            red: { bg: '#fef2f2', border: '#fecaca', title: '#991b1b', icon: '#dc2626' },
            amber: { bg: '#fffbeb', border: '#fde68a', title: '#92400e', icon: '#d97706' },
            green: { bg: '#f0fdf4', border: '#bbf7d0', title: '#166534', icon: '#16a34a' },
            blue: { bg: '#eff6ff', border: '#bfdbfe', title: '#1e40af', icon: '#2563eb' },
            purple: { bg: '#faf5ff', border: '#e9d5ff', title: '#6b21a8', icon: '#9333ea' }
        };

        cont.innerHTML = consejos.map(c => {
            const st = paleta[c.nivel] || paleta.blue;
            return `
                <div style="background:${st.bg}; border:1px solid ${st.border}; border-left:4px solid ${st.icon}; border-radius:10px; padding:12px 14px; margin-bottom:10px;">
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
                        <div style="flex:1; min-width:220px;">
                            <div style="font-size:13.5px; font-weight:800; color:${st.title}; display:flex; align-items:center; gap:7px; margin-bottom:4px;">
                                <i class="fas ${c.icono}" style="color:${st.icon};"></i> ${esc(c.titulo)}
                            </div>
                            <div style="font-size:12.5px; color:#334155; line-height:1.45;">${c.texto}</div>
                        </div>
                        ${c.accionTxt ? `
                            <button type="button" onclick="${c.accionFn}" style="background:#ffffff; color:${st.title}; border:1px solid ${st.border}; padding:6px 12px; border-radius:6px; font-size:12px; font-weight:700; cursor:pointer; white-space:nowrap;">
                                ${esc(c.accionTxt)} →
                            </button>
                        ` : ''}
                    </div>
                </div>
            `;
        }).join('');
    }

    // ---------------------------------------------------------------------
    // TAB 2: 📘 LIBRO DE VENTAS FISCALES (PROV. SNAT/2011/0071) (BLOQUE 4)
    // ---------------------------------------------------------------------
    function renderTabLibroVentas(resumen) {
        const tbody = document.getElementById('contab-ventas-tbody');
        const tfoot = document.getElementById('contab-ventas-tfoot');
        const strip = document.getElementById('contab-ventas-resumen-strip');
        if (!tbody) return;

        const q = String(document.getElementById('contab-ventas-buscar')?.value || '').trim().toLowerCase();
        const filtroAud = document.getElementById('contab-ventas-filtro-auditoria')?.value || 'todas';

        const todas = resumen.ventas;
        const filtradas = todas.filter(v => {
            if (q) {
                const blob = `${v.cliente} ${v.rif} ${v.nroFactura} ${v.nroControl} ${v.retencion.nroComprobante}`.toLowerCase();
                if (!blob.includes(q)) return false;
            }
            if (filtroAud === 'errores' && !v.auditoria.tieneErrores && !v.auditoria.tieneAdvertencias) return false;
            if (filtroAud === 'pendiente_pdf' && !v.retencion.pendientePdf) return false;
            if (filtroAud === 'con_retencion' && !v.retencion.retiene) return false;
            return true;
        });

        if (strip) {
            strip.innerHTML = `
                <div class="contab-mini-stat"><span>Facturas Fiscales</span><strong>${todas.length}</strong></div>
                <div class="contab-mini-stat"><span>Base Imponible</span><strong>${fmtBs(resumen.iva.ventasGravadasBaseBs)}</strong></div>
                <div class="contab-mini-stat"><span>Débito Fiscal</span><strong>${fmtBs(resumen.iva.debitoFiscalBs)}</strong></div>
                <div class="contab-mini-stat"><span>IVA Retenido (PDF / Pend.)</span><strong style="color:#166534;">${fmtBs(resumen.iva.retIvaConPdfBs)} <small style="color:#b45309;">(+${fmtBs(resumen.iva.retIvaPendPdfBs)})</small></strong></div>
                <div class="contab-mini-stat"><span>Errores / Alertas</span><strong style="color:${resumen.auditoria.erroresCount > 0 ? '#dc2626' : '#166534'};">${resumen.auditoria.erroresCount} / ${resumen.auditoria.advertenciasCount}</strong></div>
            `;
        }

        if (filtradas.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="16" style="text-align:center; padding:28px; color:#64748b;">
                        <i class="fas fa-book-open" style="font-size:24px; color:#cbd5e1; display:block; margin-bottom:8px;"></i>
                        No hay facturas fiscales registradas para <strong>${MESES_NOMBRE[parseInt(state.mes, 10) - 1]} ${state.anio}</strong>.<br>
                        <small>Las Notas de Entrega (N/E) y pedidos sin facturar se mantienen excluidos automáticamente.</small>
                    </td>
                </tr>
            `;
            if (tfoot) tfoot.innerHTML = '';
            return;
        }

        let sumTotal = 0, sumExento = 0, sumBase = 0, sumDebito = 0, sumRet = 0, sumIgtf = 0;

        tbody.innerHTML = filtradas.map((v, idx) => {
            if (!v.esAnulada) {
                sumTotal = round2(sumTotal + v.totalConIvaBs);
                sumExento = round2(sumExento + v.exentoBs);
                sumBase = round2(sumBase + v.baseImponibleBs);
                sumDebito = round2(sumDebito + v.debitoFiscalBs);
                sumRet = round2(sumRet + v.retencion.ivaRetenidoBs);
                sumIgtf = round2(sumIgtf + v.igtfPercibidoBs);
            }

            let retBadge = '<span style="color:#94a3b8; font-size:11px;">No retiene</span>';
            if (v.retencion.retiene) {
                if (v.retencion.origen === 'archivo' || v.retencion.origen === 'archivo_y_manual' || v.retencion.tienePdf) {
                    retBadge = `<span style="display:inline-flex; align-items:center; gap:4px; background:#dcfce7; color:#166534; border:1px solid #86efac; padding:2px 6px; border-radius:4px; font-size:10.5px; font-weight:700;">🤖 Retención Archivada</span>`;
                } else {
                    retBadge = `<span style="display:inline-flex; align-items:center; gap:4px; background:#fef3c7; color:#92400e; border:1px solid #fde68a; padding:2px 6px; border-radius:4px; font-size:10.5px; font-weight:700;">⏳ Calculada (Pendiente Comprobante PDF)</span>`;
                }
            } else if (v.retencion.origen === 'manual_no') {
                retBadge = `<span style="background:#f1f5f9; color:#64748b; padding:2px 6px; border-radius:4px; font-size:10.5px;">No retiene (Manual)</span>`;
            }

            const pdfBtn = v.retencion.linkPdf
                ? `<a href="${esc(v.retencion.linkPdf)}" target="_blank" rel="noopener noreferrer" style="display:inline-flex; align-items:center; gap:4px; background:#1d6fa5; color:#fff; padding:4px 8px; border-radius:4px; text-decoration:none; font-size:11px; font-weight:700; margin-top:4px;"><i class="fas fa-file-pdf"></i> 📄 Ver PDF</a>`
                : '';

            let audHtml = '';
            if (v.esAnulada) {
                audHtml = `<span style="background:#fee2e2; color:#991b1b; padding:3px 7px; border-radius:4px; font-size:11px; font-weight:700;">❌ ANULADA${v.notaCredito ? ' • N/C ' + esc(v.notaCredito) : ''}</span>`;
            } else if (v.auditoria.tieneErrores) {
                audHtml = `<span style="background:#fee2e2; color:#991b1b; padding:3px 7px; border-radius:4px; font-size:11px; font-weight:700; display:inline-block;" title="${esc(v.auditoria.errores.join(' | '))}">❌ Error (${v.auditoria.errores.length})</span><div style="font-size:10px; color:#b91c1c; margin-top:2px;">${esc(v.auditoria.errores[0])}</div>`;
            } else if (v.auditoria.tieneAdvertencias) {
                audHtml = `<span style="background:#fef3c7; color:#92400e; padding:3px 7px; border-radius:4px; font-size:11px; font-weight:700; display:inline-block;" title="${esc(v.auditoria.advertencias.join(' | '))}">⚠️ Alerta</span><div style="font-size:10px; color:#b45309; margin-top:2px;">${esc(v.auditoria.advertencias[0])}</div>`;
            } else {
                audHtml = `<span style="background:#dcfce7; color:#166534; padding:3px 7px; border-radius:4px; font-size:11px; font-weight:700;">✅ OK</span>`;
            }

            const rowBg = v.esAnulada ? '#f8fafc' : (v.auditoria.tieneErrores ? '#fef2f2' : (v.auditoria.tieneAdvertencias ? '#fffbeb' : '#ffffff'));

            return `
                <tr style="background:${rowBg};">
                    <td data-label="N° Op.">${idx + 1}</td>
                    <td data-label="Fecha">${esc(v.fechaInfo.dmy)}</td>
                    <td data-label="RIF Cliente"><span style="font-family:monospace; font-weight:700; ${!esRifValido(v.rif) && !v.esAnulada ? 'color:#dc2626;' : ''}">${esc(v.rif || 'SIN RIF')}</span></td>
                    <td data-label="Razón Social"><strong>${esc(v.cliente)}</strong></td>
                    <td data-label="N° Factura Fiscal"><strong style="color:#385723;">${esc(v.nroFactura)}</strong></td>
                    <td data-label="N° Control">${v.nroControl ? `<code>${esc(v.nroControl)}</code>` : '<span style="color:#d97706; font-size:11px; font-weight:700;">Sin Control</span>'}</td>
                    <td data-label="Total con IVA (Bs)" style="text-align:right; font-weight:700;">${fmtNum(v.totalConIvaBs)}</td>
                    <td data-label="Exentas (Bs)" style="text-align:right;">${fmtNum(v.exentoBs)}</td>
                    <td data-label="Base Imponible (Bs)" style="text-align:right;">${fmtNum(v.baseImponibleBs)}</td>
                    <td data-label="% Alíc." style="text-align:center;">${v.alicuota}%</td>
                    <td data-label="Débito Fiscal (Bs)" style="text-align:right; font-weight:700;">${fmtNum(v.debitoFiscalBs)}</td>
                    <td data-label="% Ret." style="text-align:center;">${v.retencion.retiene ? `${v.retencion.pctIva}%` : '0%'}</td>
                    <td data-label="IVA Retenido (Bs)" style="text-align:right;">
                        <strong style="color:${v.retencion.retiene ? '#166534' : '#94a3b8'};">${fmtNum(v.retencion.ivaRetenidoBs)}</strong>
                        <div style="margin-top:3px;">${retBadge}</div>
                        ${pdfBtn}
                    </td>
                    <td data-label="N° Comprobante">${v.retencion.nroComprobante ? `<code>${esc(v.retencion.nroComprobante)}</code>` : '<span style="color:#94a3b8;">—</span>'}</td>
                    <td data-label="IGTF (Bs)" style="text-align:right;">${fmtNum(v.igtfPercibidoBs)}</td>
                    <td data-label="Auditoría y Acciones">
                        <div style="margin-bottom:6px;">${audHtml}</div>
                        <div style="display:flex; gap:4px; flex-wrap:wrap;">
                            <button type="button" onclick="window.abrirModalRetencionManual('${esc(v.docId)}')" style="background:#0e7490; color:#fff; border:none; padding:5px 8px; border-radius:5px; font-size:11px; font-weight:700; cursor:pointer;">✏️ Retención</button>
                            <button type="button" onclick="window.abrirModalVentaFiscal('${esc(v.docId)}')" style="background:#385723; color:#fff; border:none; padding:5px 8px; border-radius:5px; font-size:11px; font-weight:700; cursor:pointer;">✏️ Fiscal</button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        if (tfoot) {
            tfoot.innerHTML = `
                <tr style="background:#e2f0d9; font-weight:800; color:#1e3a1e; border-top:2px solid #385723;">
                    <td colspan="6" data-label="Resumen del Mes" style="text-align:right; padding:10px 12px;">TOTALES DEL MES (${filtradas.length} reg.):</td>
                    <td data-label="Total Ventas c/IVA (Bs)" style="text-align:right; padding:10px 12px;">${fmtNum(sumTotal)}</td>
                    <td data-label="Ventas Exentas (Bs)" style="text-align:right; padding:10px 12px;">${fmtNum(sumExento)}</td>
                    <td data-label="Base Imponible (Bs)" style="text-align:right; padding:10px 12px;">${fmtNum(sumBase)}</td>
                    <td class="contab-tfoot-spacer" style="text-align:center;">—</td>
                    <td data-label="Débito Fiscal IVA (Bs)" style="text-align:right; padding:10px 12px;">${fmtNum(sumDebito)}</td>
                    <td class="contab-tfoot-spacer" style="text-align:center;">—</td>
                    <td data-label="IVA Retenido (Bs)" style="text-align:right; padding:10px 12px;">${fmtNum(sumRet)}</td>
                    <td class="contab-tfoot-spacer" style="text-align:center;">—</td>
                    <td data-label="IGTF Percibido (Bs)" style="text-align:right; padding:10px 12px;">${fmtNum(sumIgtf)}</td>
                    <td class="contab-tfoot-spacer">—</td>
                </tr>
            `;
        }
    }

    // ---------------------------------------------------------------------
    // TAB 3: 📗 LIBRO DE COMPRAS FISCALES (BLOQUE 4)
    // ---------------------------------------------------------------------
    function renderTabLibroCompras(resumen) {
        const tbody = document.getElementById('contab-compras-tbody');
        const tfoot = document.getElementById('contab-compras-tfoot');
        const strip = document.getElementById('contab-compras-resumen-strip');
        if (!tbody) return;

        const compras = resumen.compras;

        if (strip) {
            strip.innerHTML = `
                <div class="contab-mini-stat"><span>Documentos</span><strong>${compras.length}</strong></div>
                <div class="contab-mini-stat"><span>Total con IVA</span><strong>${fmtBs(resumen.iva.totalComprasConIvaBs)}</strong></div>
                <div class="contab-mini-stat"><span>Base Imponible</span><strong>${fmtBs(resumen.iva.comprasGravadasBaseBs)}</strong></div>
                <div class="contab-mini-stat"><span>Crédito Fiscal</span><strong style="color:#166534;">${fmtBs(resumen.iva.creditoFiscalBs)}</strong></div>
                <div class="contab-mini-stat"><span>Compras Exentas</span><strong>${fmtBs(resumen.iva.comprasExentasBs)}</strong></div>
            `;
        }

        if (compras.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="14" style="text-align:center; padding:28px; color:#64748b;">
                        <i class="fas fa-shopping-bag" style="font-size:24px; color:#cbd5e1; display:block; margin-bottom:8px;"></i>
                        No hay facturas de compra o planillas DUA registradas en <strong>${MESES_NOMBRE[parseInt(state.mes, 10) - 1]} ${state.anio}</strong>.<br>
                        <small>Usa el botón "+ Registrar Factura de Compra / Importación Fiscal" para cargar tus créditos fiscales y deducciones ISLR.</small>
                    </td>
                </tr>
            `;
            if (tfoot) tfoot.innerHTML = '';
            return;
        }

        let sumTot = 0, sumEx = 0, sumBase = 0, sumCred = 0;

        tbody.innerHTML = compras.map((c, idx) => {
            sumTot = round2(sumTot + c.totalConIvaBs);
            sumEx = round2(sumEx + c.montoExentoBs);
            sumBase = round2(sumBase + c.baseImponibleBs);
            sumCred = round2(sumCred + c.creditoFiscalBs);

            const tipoBadge = c.tipo.includes('Importación') || c.tipo.includes('DUA')
                ? `<span style="background:#e0f2fe; color:#0369a1; padding:2px 7px; border-radius:4px; font-size:10.5px; font-weight:700;">🚢 ${esc(c.tipo)}</span>`
                : `<span style="background:#dcfce7; color:#166534; padding:2px 7px; border-radius:4px; font-size:10.5px; font-weight:700;">🇻🇪 ${esc(c.tipo)}</span>`;

            return `
                <tr>
                    <td data-label="N° Op.">${idx + 1}</td>
                    <td data-label="Fecha">${esc(c.fechaInfo.dmy)}</td>
                    <td data-label="RIF Proveedor"><span style="font-family:monospace; font-weight:700;">${esc(c.rifProveedor)}</span></td>
                    <td data-label="Razón Social"><strong>${esc(c.razonSocial)}</strong></td>
                    <td data-label="N° Factura / DUA"><strong>${esc(c.nroFactura)}</strong></td>
                    <td data-label="N° Control">${c.nroControl ? `<code>${esc(c.nroControl)}</code>` : '—'}</td>
                    <td data-label="Tipo">${tipoBadge}</td>
                    <td data-label="Total con IVA (Bs)" style="text-align:right; font-weight:700;">${fmtNum(c.totalConIvaBs)}</td>
                    <td data-label="Exento (Bs)" style="text-align:right;">${fmtNum(c.montoExentoBs)}</td>
                    <td data-label="Base Imponible (Bs)" style="text-align:right;">${fmtNum(c.baseImponibleBs)}</td>
                    <td data-label="% Alíc." style="text-align:center;">${c.alicuotaIva}%</td>
                    <td data-label="Crédito Fiscal (Bs)" style="text-align:right; font-weight:700; color:#166534;">${fmtNum(c.creditoFiscalBs)}</td>
                    <td data-label="Categoría ISLR"><span style="font-size:11px; background:#f1f5f9; padding:2px 7px; border-radius:4px; color:#334155;">${esc(c.categoriaIslr)}</span></td>
                    <td data-label="Acciones">
                        <div style="display:flex; gap:5px; justify-content:center;">
                            <button type="button" onclick="window.abrirModalCompraFiscal('${esc(c.docId)}')" style="background:#1d6fa5; color:#fff; border:none; padding:5px 8px; border-radius:4px; cursor:pointer; font-size:11px;" title="Editar"><i class="fas fa-edit"></i></button>
                            <button type="button" onclick="window.eliminarCompraFiscal('${esc(c.docId)}')" style="background:#d9534f; color:#fff; border:none; padding:5px 8px; border-radius:4px; cursor:pointer; font-size:11px;" title="Eliminar"><i class="fas fa-trash"></i></button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        if (tfoot) {
            tfoot.innerHTML = `
                <tr style="background:#e2f0d9; font-weight:800; color:#1e3a1e; border-top:2px solid #385723;">
                    <td colspan="7" data-label="Resumen del Mes" style="text-align:right; padding:10px 12px;">TOTALES DEL MES (${compras.length} reg.):</td>
                    <td data-label="Total c/IVA (Bs)" style="text-align:right; padding:10px 12px;">${fmtNum(sumTot)}</td>
                    <td data-label="Exento (Bs)" style="text-align:right; padding:10px 12px;">${fmtNum(sumEx)}</td>
                    <td data-label="Base Imponible (Bs)" style="text-align:right; padding:10px 12px;">${fmtNum(sumBase)}</td>
                    <td class="contab-tfoot-spacer" style="text-align:center;">—</td>
                    <td data-label="Crédito Fiscal (Bs)" style="text-align:right; padding:10px 12px;">${fmtNum(sumCred)}</td>
                    <td class="contab-tfoot-spacer" colspan="2">—</td>
                </tr>
            `;
        }
    }

    // ---------------------------------------------------------------------
    // TAB 4: 📅 CALENDARIO SENIAT 2027 (BLOQUE 6)
    // ---------------------------------------------------------------------
    function renderTabCalendario() {
        const grid = document.getElementById('contab-calendario-grid');
        const btnSpe = document.getElementById('btn-importar-spe-providencia');
        const infoCond = document.getElementById('contab-calendario-condicion-info');
        if (!grid) return;

        const esEspecial = state.perfilFiscal.condicionSeniat === 'especial';
        const aplicaMuni = state.perfilFiscal.aplicaImpuestoMunicipal === true;
        if (btnSpe) btnSpe.style.display = esEspecial ? 'inline-flex' : 'none';
        if (infoCond) {
            if (esEspecial) {
                infoCond.innerHTML = `<strong>Modo Sujeto Pasivo Especial (Terminal ${esc(state.perfilFiscal.terminalRif)}):</strong> Puedes importar la Providencia SENIAT oficial para actualizar fechas exactas del terminal ${esc(state.perfilFiscal.terminalRif)}.${aplicaMuni ? '' : ' <span style="color:#475569;">(Sin Impuesto Municipal activo)</span>'}`;
            } else {
                const muniPart = aplicaMuni ? `, Municipal hasta el ${state.parametros.diaLimiteMunicipal}` : '';
                infoCond.innerHTML = `<strong>Contribuyente Ordinario (RIF ${esc(state.perfilFiscal.rif)} • Terminal ${esc(state.perfilFiscal.terminalRif)}):</strong> IVA del 1 al ${state.parametros.diaLimiteIvaOrdinario}, Ret. ISLR primeros ${state.parametros.diaLimiteRetIslr} días${muniPart} y Definitiva ISLR hasta el 31/03.${aplicaMuni ? '' : ' <span style="color:#475569;">(Operación a puerta cerrada sin Impuesto Municipal activo)</span>'}`;
            }
        }

        const selFiltroTipo = document.getElementById('contab-calendario-filtro-tipo');
        if (selFiltroTipo) {
            const optMuni = selFiltroTipo.querySelector('option[value="MUNICIPAL"]');
            if (optMuni) {
                optMuni.hidden = !aplicaMuni;
                optMuni.disabled = !aplicaMuni;
            }
            if (!aplicaMuni && selFiltroTipo.value === 'MUNICIPAL') {
                selFiltroTipo.value = 'todos';
            }
        }

        const obligaciones = state.obligacionesPorAnio[String(state.anio)] || [];
        const filtroTipo = selFiltroTipo?.value || 'todos';
        const filtroEstado = document.getElementById('contab-calendario-filtro-estado')?.value || 'todos';

        const filtradas = obligaciones.filter(ob => {
            if (!aplicaMuni && ob.tipo === 'MUNICIPAL' && !ob.declarado) return false;
            if (filtroTipo !== 'todos' && ob.tipo !== filtroTipo) return false;
            if (filtroEstado === 'pendientes' && ob.declarado) return false;
            if (filtroEstado === 'declaradas' && !ob.declarado) return false;
            return true;
        });

        if (filtradas.length === 0) {
            grid.innerHTML = '<div style="grid-column:1 / -1; text-align:center; padding:30px; color:#64748b; background:#fff; border-radius:10px; border:1px dashed #cbd5e1;">No hay obligaciones con este filtro.</div>';
            return;
        }

        grid.innerHTML = filtradas.map(ob => {
            const sem = obtenerEstadoSemaforoObligacion(ob);
            const fVenc = parseFechaContable(ob.fechaVencimiento)?.dmy || ob.fechaVencimiento;
            const tipoTag = ob.tipo === 'IVA'
                ? 'IVA Mensual'
                : (ob.tipo === 'RET_ISLR'
                    ? 'Ret. ISLR'
                    : (ob.tipo === 'MUNICIPAL'
                        ? 'Municipal'
                        : (ob.tipo === 'REGISTRO_MERCANTIL' ? 'Registro Mercantil' : 'ISLR Anual')));
            const tipoStyle = ob.tipo === 'REGISTRO_MERCANTIL'
                ? 'background:#ede9fe; color:#6d28d9; border:1px solid #ddd6fe;'
                : 'background:#ffffff; color:#475569; border:1px solid #e2e8f0;';

            return `
                <div style="background:${sem.bg}; border:1.5px solid ${sem.border}; border-radius:12px; padding:14px; display:flex; flex-direction:column; justify-content:space-between; gap:10px;">
                    <div>
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:6px;">
                            <span style="font-size:10.5px; font-weight:800; text-transform:uppercase; ${tipoStyle} padding:2px 8px; border-radius:999px;">${esc(tipoTag)}</span>
                            <span style="background:${sem.badgeBg}; color:${sem.badgeText}; padding:3px 8px; border-radius:999px; font-size:11px; font-weight:800;">
                                ${sem.emoji} ${esc(sem.label)}
                            </span>
                        </div>
                        <div style="font-weight:800; font-size:14px; color:#0f172a; line-height:1.3;">${esc(ob.titulo)}</div>
                        <div style="font-size:12px; color:#475569; margin-top:4px;"><i class="fas fa-calendar-alt"></i> Vence: <strong>${esc(fVenc)}</strong></div>
                        <div style="font-size:11px; color:#64748b; margin-top:2px;">${esc(ob.ventanaTexto)}</div>
                        ${ob.tipo === 'REGISTRO_MERCANTIL' && ob.nota ? `<div style="font-size:11px; color:#5b21b6; margin-top:4px;">⚖️ ${esc(ob.nota)}</div>` : ''}
                        ${ob.declarado ? `
                            <div style="margin-top:6px; font-size:11px; color:#166534; background:#dcfce7; padding:5px 8px; border-radius:6px;">
                                ✅ Presentada el <strong>${esc(ob.fechaDeclaracion || 'N/A')}</strong>${ob.nroPlanilla ? ` • Planilla: <code>${esc(ob.nroPlanilla)}</code>` : ''}
                            </div>
                        ` : ''}
                    </div>
                    <div style="display:flex; flex-wrap:wrap; gap:6px; padding-top:8px; border-top:1px dashed ${sem.border};">
                        <button type="button" onclick="window.irACifrasPeriodoObligacion(${ob.periodoAnio}, '${esc(ob.periodoMes)}')" style="flex:1; background:#ffffff; color:#385723; border:1px solid #c3e6cb; padding:6px 8px; border-radius:6px; font-size:11.5px; font-weight:700; cursor:pointer;">
                            📊 Ir a Cifras del Período
                        </button>
                        <button type="button" onclick="window.descargarICSRecordatorio('${esc(ob.id)}')" style="background:#ffffff; color:#1d6fa5; border:1px solid #bae6fd; padding:6px 8px; border-radius:6px; font-size:11.5px; font-weight:700; cursor:pointer;" title="Descargar recordatorio .ics (3d y 1d antes)">
                            📆 .ics
                        </button>
                        <button type="button" onclick="window.abrirModalDeclararObligacion('${esc(ob.id)}')" style="background:${ob.declarado ? '#64748b' : '#385723'}; color:#fff; border:none; padding:6px 10px; border-radius:6px; font-size:11.5px; font-weight:700; cursor:pointer;">
                            ${ob.declarado ? '✏️ Editar' : '✅ Marcar Declarado'}
                        </button>
                    </div>
                </div>
            `;
        }).join('');
    }

    // ---------------------------------------------------------------------
    // TAB 5: ⚖️ RADAR REFORMA Y GACETA IA (BLOQUE 7)
    // ---------------------------------------------------------------------
    function renderTabRadarGaceta() {
        const recEl = document.getElementById('contab-radar-recordatorio');
        const resEl = document.getElementById('contab-radar-resultado-activo');
        const histEl = document.getElementById('contab-radar-historial');

        const pendientes = state.alertasGaceta.filter(a => a.estado === 'Pendiente de Revisión');
        const ultimoTs = state.alertasGaceta[0]?.timestamp || 0;
        const diasSinScan = ultimoTs ? Math.floor((Date.now() - ultimoTs) / 86400000) : 999;

        if (recEl) {
            if (pendientes.length > 0 || diasSinScan > 7) {
                recEl.style.display = 'flex';
                recEl.innerHTML = `
                    <i class="fas fa-bell" style="color:#d97706;"></i>
                    <span>${pendientes.length > 0
                        ? `Tienes <strong>${pendientes.length}</strong> análisis de Gaceta Oficial en estado <em>Pendiente de Revisión</em>.`
                        : `Han pasado más de 7 días desde el último escaneo de Gaceta Oficial / SENIAT.`}
                    </span>
                `;
            } else {
                recEl.style.display = 'none';
            }
        }

        if (resEl) {
            if (!state.ultimoResultadoRadar) {
                resEl.innerHTML = `
                    <div style="text-align:center; padding:26px; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:10px; color:#64748b;">
                        <i class="fas fa-balance-scale" style="font-size:28px; color:#94a3b8; margin-bottom:8px; display:block;"></i>
                        Pulsa <strong>"🔍 Consultar Novedades en Gaceta Oficial / SENIAT"</strong> para consultar en tiempo real con Google Search Grounding, o sube una Gaceta/Providencia para compararla con tus parámetros vigentes.
                    </div>
                `;
            } else {
                resEl.innerHTML = renderTarjetaResultadoRadar(state.ultimoResultadoRadar);
            }
        }

        if (histEl) {
            if (state.alertasGaceta.length === 0) {
                histEl.innerHTML = '<div style="text-align:center; padding:20px; color:#94a3b8; font-size:13px;">Aún no hay análisis guardados en <code>alertas_gaceta</code>.</div>';
            } else {
                histEl.innerHTML = state.alertasGaceta.map(al => {
                    const estColor = al.estado === 'Aplicado'
                        ? 'background:#dcfce7; color:#166534; border-color:#86efac;'
                        : (al.estado === 'Descartado'
                            ? 'background:#f1f5f9; color:#64748b; border-color:#cbd5e1;'
                            : 'background:#fef3c7; color:#92400e; border-color:#fde68a;');
                    return `
                        <div style="background:#fff; border:1px solid #e2e8f0; border-radius:10px; padding:12px 14px; margin-bottom:10px;">
                            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; flex-wrap:wrap;">
                                <div>
                                    <span style="font-size:11px; color:#64748b;">${esc(al.fecha || '')} • ${al.tipo === 'busqueda_web' ? '🌐 Búsqueda Web Grounding' : '📄 Documento / Texto'}</span>
                                    <h4 style="margin:2px 0; font-size:14.5px; color:#0f172a;">${esc(al.titulo || 'Análisis Tributario')}</h4>
                                </div>
                                <span style="padding:3px 9px; border-radius:999px; font-size:11px; font-weight:800; border:1px solid; ${estColor}">${esc(al.estado || 'Pendiente de Revisión')}</span>
                            </div>
                            <p style="font-size:12.5px; color:#334155; margin:6px 0;">${esc(al.resumen || '')}</p>
                            <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:8px;">
                                <button type="button" onclick="window.verAlertaGacetaEnPanel('${esc(al.id)}')" style="background:#eef3f0; color:#385723; border:1px solid #c3e6cb; padding:5px 10px; border-radius:6px; font-size:11.5px; font-weight:700; cursor:pointer;">👁️ Ver Detalle / Aplicar</button>
                                ${al.estado !== 'Descartado' ? `<button type="button" onclick="window.cambiarEstadoAlertaGaceta('${esc(al.id)}', 'Descartado')" style="background:#f8fafc; color:#64748b; border:1px solid #cbd5e1; padding:5px 10px; border-radius:6px; font-size:11.5px; font-weight:700; cursor:pointer;">Descartar</button>` : ''}
                            </div>
                        </div>
                    `;
                }).join('');
            }
        }
    }

    function renderTarjetaResultadoRadar(al) {
        const oficiales = Array.isArray(al.cambiosOficiales) ? al.cambiosOficiales : [];
        const discusion = Array.isArray(al.enDiscusion) ? al.enDiscusion : [];
        const nivel1 = Array.isArray(al.cambiosParametrosNivel1) ? al.cambiosParametrosNivel1 : [];
        const nivel2 = Array.isArray(al.cambiosEstructuralesNivel2) ? al.cambiosEstructuralesNivel2 : [];
        const fuentes = Array.isArray(al.fuentes) ? al.fuentes : [];

        const oficialesHtml = oficiales.length > 0
            ? oficiales.map(c => `
                <li style="margin-bottom:8px; padding:8px 10px; background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px;">
                    <div style="font-weight:800; color:#166534; font-size:13px;">✅ ${esc(c.tema || 'Cambio Oficial')}</div>
                    <div style="font-size:12px; color:#334155; margin-top:2px;">${esc(c.detalle || '')}</div>
                    <div style="font-size:11px; color:#15803d; margin-top:4px;"><strong>Gaceta/Providencia:</strong> ${esc(c.gaceta || 'Citada en fuente')} • <strong>Fecha:</strong> ${esc(c.fechaPublicacion || 'N/D')} • <strong>Fuente:</strong> ${esc(c.fuente || 'Oficial')}</div>
                </li>
            `).join('')
            : `<div style="padding:10px; background:#f8fafc; border-radius:8px; font-size:12.5px; color:#475569;">ℹ️ Sin cambios confirmados en Gaceta Oficial para los temas consultados.</div>`;

        const discusionHtml = discusion.length > 0
            ? discusion.map(d => `
                <li style="margin-bottom:6px; padding:8px 10px; background:#fffbeb; border:1px solid #fde68a; border-radius:8px;">
                    <div style="font-weight:800; color:#92400e; font-size:12.5px;">⚠️ ${esc(d.tema || 'Propuesta / Proyecto')}</div>
                    <div style="font-size:12px; color:#451a03; margin-top:2px;">${esc(d.detalle || '')}</div>
                    <div style="font-size:11px; color:#b45309; margin-top:3px;">Estado: En discusión / No publicado en Gaceta Oficial (${esc(d.fuente || 'Referencia')})</div>
                </li>
            `).join('')
            : `<div style="padding:10px; background:#f8fafc; border-radius:8px; font-size:12px; color:#64748b;">No se reportaron proyectos pendientes adicionales.</div>`;

        const nivel1Html = nivel1.length > 0
            ? nivel1.map((p, idx) => `
                <div style="background:#ffffff; border:1.5px solid #86efac; border-radius:10px; padding:12px; margin-bottom:8px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                    <div>
                        <div style="font-size:12px; font-weight:800; color:#166534;">Nivel 1 • ${esc(p.etiqueta || p.campo)}</div>
                        <div style="font-size:13px; margin-top:3px;">
                            <span style="color:#64748b;">Actual: <strong>${esc(JSON.stringify(p.valorActual ?? state.parametros[p.campo]))}</strong></span>
                            <span style="margin:0 6px;">→</span>
                            <span style="color:#166534; font-weight:800;">Nuevo según Gaceta: ${esc(JSON.stringify(p.valorNuevo))}</span>
                        </div>
                        <div style="font-size:11px; color:#475569; margin-top:3px;">Vigente desde: <strong>${esc(p.vigenteDesde || fechaHoyISO())}</strong> • Ref: ${esc(p.gaceta || al.titulo || '')}</div>
                    </div>
                    <button type="button" onclick="window.aplicarCambioNivel1('${esc(al.id || '')}', ${idx})" style="background:#16a34a; color:#fff; border:none; padding:8px 14px; border-radius:8px; font-size:12.5px; font-weight:800; cursor:pointer;">
                        ✅ Aplicar Cambio en el Sistema
                    </button>
                </div>
            `).join('')
            : '<div style="font-size:12px; color:#64748b;">No hay actualizaciones numéricas de Nivel 1 pendientes de aplicar.</div>';

        const nivel2Html = nivel2.length > 0
            ? nivel2.map((e, idx) => {
                const promptTech = e.promptTecnico || construirPromptTecnicoNivel2(e, al);
                return `
                    <div style="background:#faf5ff; border:1.5px solid #d8b4fe; border-radius:10px; padding:12px; margin-bottom:10px;">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
                            <strong style="color:#6b21a8; font-size:13px;">🛠️ Nivel 2 • Cambio Estructural: ${esc(e.titulo || 'Adaptación de Ley')}</strong>
                            <button type="button" onclick="window.copiarPromptNivel2('${esc(al.id || '')}', ${idx}, this)" style="background:#7c3aed; color:#fff; border:none; padding:6px 12px; border-radius:6px; font-size:12px; font-weight:700; cursor:pointer;">
                                📋 Copiar Prompt
                            </button>
                        </div>
                        <p style="font-size:12px; color:#4c1d95; margin:0 0 8px 0;">${esc(e.descripcion || '')}</p>
                        <div style="font-size:11px; font-weight:800; color:#6b21a8; margin-bottom:4px;">🛠️ Prompt Técnico de Mejora Listo para Antigravity:</div>
                        <textarea readonly rows="5" style="width:100%; font-family:monospace; font-size:11.5px; padding:8px; border:1px solid #d8b4fe; border-radius:6px; background:#fff; color:#1e293b;">${esc(promptTech)}</textarea>
                    </div>
                `;
            }).join('')
            : '';

        const fuentesHtml = fuentes.length > 0
            ? `<div style="margin-top:10px; padding-top:8px; border-top:1px solid #e2e8f0; font-size:11.5px;">
                <strong style="color:#334155;">🔗 Fuentes Consultadas:</strong>
                <ul style="margin:4px 0 0 18px; padding:0;">
                    ${fuentes.map(f => `<li><a href="${esc(f.uri || '#')}" target="_blank" rel="noopener noreferrer" style="color:#1d6fa5; text-decoration:underline;">${esc(f.title || f.uri || 'Fuente')}</a></li>`).join('')}
                </ul>
               </div>`
            : '';

        return `
            <div style="background:#fff; border:1.5px solid #c3e6cb; border-radius:12px; padding:16px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; border-bottom:1px solid #e2e8f0; padding-bottom:10px; margin-bottom:12px;">
                    <div>
                        <h4 style="margin:0; font-size:16px; color:#385723; font-family:'Oswald', sans-serif;">${esc(al.titulo || 'Resultado de Análisis Tributario')}</h4>
                        <span style="font-size:11.5px; color:#64748b;">${esc(al.fecha || '')} • Estado: <strong>${esc(al.estado || 'Pendiente de Revisión')}</strong></span>
                    </div>
                </div>
                <p style="font-size:13px; color:#1e293b; line-height:1.5; margin:0 0 12px 0;">${esc(al.resumen || '')}</p>

                <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:12px; margin-bottom:14px;">
                    <div>
                        <div style="font-size:12px; font-weight:800; color:#166534; margin-bottom:6px;">✅ Oficial en Gaceta</div>
                        <ul style="list-style:none; margin:0; padding:0;">${oficialesHtml}</ul>
                    </div>
                    <div>
                        <div style="font-size:12px; font-weight:800; color:#92400e; margin-bottom:6px;">⚠️ En Discusión / Proyecto</div>
                        <ul style="list-style:none; margin:0; padding:0;">${discusionHtml}</ul>
                    </div>
                </div>

                <div style="border-top:1px solid #e2e8f0; padding-top:12px;">
                    <div style="font-size:13px; font-weight:800; color:#0f172a; margin-bottom:8px;">Motor de Actualización Asistida (Requiere tu aprobación)</div>
                    ${nivel1Html}
                    ${nivel2Html}
                </div>
                ${fuentesHtml}
            </div>
        `;
    }

    function construirPromptTecnicoNivel2(item, alerta) {
        return `En el repositorio fbparts-2-, adapta el módulo de Contabilidad y Tributos (contabilidad_fiscal.js, admin.html, admin_logic.js y firestore.rules) según el cambio normativo oficial "${alerta?.titulo || item?.titulo}":\n` +
            `- Cambio requerido: ${item?.descripcion || ''}\n` +
            `- Archivos sugeridos: ${Array.isArray(item?.archivos) ? item.archivos.join(', ') : 'contabilidad_fiscal.js, admin.html, firestore.rules'}\n` +
            `- Criterio: Mantener separación estricta entre contabilidad fiscal y control gerencial interno, conservar vigencias históricas en configuracion/parametros_tributarios.historialVigencias y actualizar cálculos/exportaciones CSV/PDF sin romper versiones previas.`;
    }

    // ---------------------------------------------------------------------
    // TAB 6: 📈 CONTROL GERENCIAL INTERNO (USO PRIVADO) (BLOQUE 2)
    // ---------------------------------------------------------------------
    function renderTabControlGerencial() {
        const kpisEl = document.getElementById('contab-gerencial-kpis');
        const detEl = document.getElementById('contab-gerencial-detalle');
        if (!kpisEl || !detEl) return;

        const g = calcularControlGerencialMes(state.anio, state.mes);
        const mesNombre = MESES_NOMBRE[parseInt(state.mes, 10) - 1] || state.mes;

        kpisEl.innerHTML = `
            <div class="dash-card" style="border-left:4px solid #16a34a; text-align:left;">
                <h4 style="color:#166534;">Ingresos Operativos Totales</h4>
                <div class="value" style="color:#166534;">${fmtUsd(g.totalIngresosOpUSD)}</div>
                <div style="font-size:12px; color:#64748b; margin-top:4px;">${fmtBs(g.totalIngresosOpBs)}</div>
                <div style="font-size:11px; color:#475569; margin-top:6px;">Operaciones Fiscales: ${fmtUsd(g.ingresosFiscalesUSD)} (${g.countFiscales}) • Notas de Entrega Internas: ${fmtUsd(g.ingresosNEUSD)} (${g.countNE}) • Pedidos sin fac.: ${fmtUsd(g.ingresosPedidosSinFacUSD)} (${g.countPedidosSinFac})</div>
            </div>
            <div class="dash-card" style="border-left:4px solid #d9534f; text-align:left;">
                <h4 style="color:#991b1b;">Costos, Importaciones y Egresos</h4>
                <div class="value" style="color:#b91c1c;">${fmtUsd(g.egresosTotalesUSD)}</div>
                <div style="font-size:12px; color:#64748b; margin-top:4px;">${fmtBs(g.egresosTotalesBs)}</div>
                <div style="font-size:11px; color:#475569; margin-top:6px;">Reventas Costo+Gastos+Com.: ${fmtUsd(g.revCostoUSD + g.revGastosUSD + g.revComisionUSD)} • Imp.: ${fmtUsd(g.impTotalUSD)} • CxP: ${fmtUsd(g.cxpOtrosUSD)}</div>
            </div>
            <div class="dash-card" style="border-left:4px solid #0284c7; text-align:left;">
                <h4 style="color:#0369a1;">Fletes y Liquidaciones (USD / EUR)</h4>
                <div class="value" style="color:#0369a1; font-size:22px;">${fmtUsd(g.motUSD)} <span style="color:#4338ca;">+ ${fmtEur(g.ejEUR)}</span></div>
                <div style="font-size:12px; color:#64748b; margin-top:4px;">${fmtBs(g.motBs + g.ejBs)}</div>
                <div style="font-size:11px; color:#475569; margin-top:6px;">🏍️ Motorizados: ${g.motCount} liq. (${fmtUsd(g.motUSD)}) • 🚐 Chofer Ejecutivo: ${g.ejCount} liq. (${fmtEur(g.ejEUR)}${g.ejUSD > 0 ? ` + ${fmtUsd(g.ejUSD)}` : ''})</div>
            </div>
            <div class="dash-card" style="border-left:4px solid #385723; background:#f0fdf4; text-align:left;">
                <h4 style="color:#385723;">Margen Operativo Neto (${mesNombre} ${state.anio})</h4>
                <div class="value" style="color:${g.margenNetoUSD >= 0 ? '#166534' : '#b91c1c'};">${fmtUsd(g.margenNetoUSD)} <small style="font-size:15px;">(${g.margenPct}%)</small></div>
                <div style="font-size:12px; color:#166534; margin-top:4px;">${fmtBs(g.margenNetoBs)}</div>
                <div style="font-size:11px; color:#475569; margin-top:6px;">Flujo de caja gerencial privado (aislado del SENIAT)</div>
            </div>
        `;

        const liqRows = g.detalleLiquidaciones.length > 0
            ? g.detalleLiquidaciones.map(l => `
                <tr>
                    <td data-label="Fecha">${esc(l.fecha || l.fechaIso)}</td>
                    <td data-label="Chofer / Motorizado">${l.esEj ? '🚐' : '🏍️'} <strong>${esc(l.motorizadoNombre || 'N/A')}</strong></td>
                    <td data-label="Tipo">${l.esEj ? '<span style="background:#e0e7ff; color:#3730a3; padding:2px 6px; border-radius:4px; font-size:11px; font-weight:700;">Chofer Ejecutivo (EUR)</span>' : '<span style="background:#dcfce7; color:#166534; padding:2px 6px; border-radius:4px; font-size:11px; font-weight:700;">Motorizado (USD)</span>'}</td>
                    <td data-label="Monto Divisa" style="text-align:right; font-weight:700;">${l.netEUR > 0 ? fmtEur(l.netEUR) : ''}${l.netEUR > 0 && l.netUSD > 0 ? ' + ' : ''}${l.netUSD > 0 || l.netEUR === 0 ? fmtUsd(l.netUSD) : ''}</td>
                    <td data-label="Equivalente Bs" style="text-align:right;">${fmtBs(l.netVES)}</td>
                    <td data-label="Referencia">${esc(l.metodoPago || '')}${l.referencia ? ' • ' + esc(l.referencia) : ''}</td>
                </tr>
            `).join('')
            : '<tr><td colspan="6" style="text-align:center; padding:16px; color:#64748b;">Sin liquidaciones registradas en este período.</td></tr>';

        detEl.innerHTML = `
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:16px; margin-bottom:18px;">
                <div class="card-form" style="margin-bottom:0;">
                    <h3 style="margin-top:0;"><i class="fas fa-cash-register"></i> Desglose de Ingresos Reales</h3>
                    <div style="font-size:13px; display:flex; flex-direction:column; gap:8px;">
                        <div style="display:flex; justify-content:space-between; border-bottom:1px solid #f1f5f9; padding-bottom:6px;">
                            <span>🧾 Operaciones Fiscales (${g.countFiscales})</span>
                            <strong>${fmtUsd(g.ingresosFiscalesUSD)} <small style="color:#64748b;">(${fmtBs(g.ingresosFiscalesBs)})</small></strong>
                        </div>
                        <div style="display:flex; justify-content:space-between; border-bottom:1px solid #f1f5f9; padding-bottom:6px;">
                            <span>📦 Notas de Entrega Internas (${g.countNE})</span>
                            <strong>${fmtUsd(g.ingresosNEUSD)} <small style="color:#64748b;">(${fmtBs(g.ingresosNEBs)})</small></strong>
                        </div>
                        <div style="display:flex; justify-content:space-between; border-bottom:1px solid #f1f5f9; padding-bottom:6px;">
                            <span>Pedidos Sin Facturar (${g.countPedidosSinFac})</span>
                            <strong>${fmtUsd(g.ingresosPedidosSinFacUSD)} <small style="color:#64748b;">(${fmtBs(g.ingresosPedidosSinFacBs)})</small></strong>
                        </div>
                        <div style="display:flex; justify-content:space-between; padding-top:4px; color:#166534; font-size:14.5px;">
                            <strong>TOTAL OPERATIVO</strong>
                            <strong>${fmtUsd(g.totalIngresosOpUSD)}</strong>
                        </div>
                    </div>
                </div>
                <div class="card-form" style="margin-bottom:0;">
                    <h3 style="margin-top:0;"><i class="fas fa-coins"></i> Reventas e Importaciones (${mesNombre})</h3>
                    <div style="font-size:13px; display:flex; flex-direction:column; gap:8px;">
                        <div style="display:flex; justify-content:space-between; border-bottom:1px solid #f1f5f9; padding-bottom:6px;">
                            <span>Reventas (${g.revCount} op.) — Venta Bruta</span>
                            <strong>${fmtUsd(g.revVentasUSD)}</strong>
                        </div>
                        <div style="display:flex; justify-content:space-between; border-bottom:1px solid #f1f5f9; padding-bottom:6px;">
                            <span>Costo Mercancía + Gastos + Comisiones</span>
                            <strong style="color:#b91c1c;">-${fmtUsd(g.revCostoUSD + g.revGastosUSD + g.revComisionUSD)}</strong>
                        </div>
                        <div style="display:flex; justify-content:space-between; border-bottom:1px solid #f1f5f9; padding-bottom:6px;">
                            <span>Importaciones / Landed Cost (${g.impCount})</span>
                            <strong style="color:#b91c1c;">-${fmtUsd(g.impTotalUSD)}</strong>
                        </div>
                        <div style="display:flex; justify-content:space-between; padding-top:4px; color:#385723; font-size:14.5px;">
                            <strong>Ganancia Neta Reventas</strong>
                            <strong>${fmtUsd(g.revNetaUSD)}</strong>
                        </div>
                    </div>
                </div>
            </div>

            <div class="card-form" style="margin-bottom:0;">
                <h3 style="margin-top:0;"><i class="fas fa-motorcycle"></i> Liquidaciones de Motorizados (USD) &amp; Chofer Ejecutivo (EUR/Bs)</h3>
                <div style="overflow-x:auto;">
                    <table class="data-table">
                        <thead>
                            <tr>
                                <th>Fecha</th>
                                <th>Motorizado / Chofer</th>
                                <th>Modalidad</th>
                                <th style="text-align:right;">Monto Divisa</th>
                                <th style="text-align:right;">Equivalente Bs</th>
                                <th>Método / Referencia</th>
                            </tr>
                        </thead>
                        <tbody>${liqRows}</tbody>
                    </table>
                </div>
            </div>
        `;
    }

    // =====================================================================
    // ⚙️ MODAL: PERFIL Y PARÁMETROS FISCALES (BLOQUE 1)
    // =====================================================================
    window.toggleAplicaImpuestoMunicipalUI = function() {
        const chk = document.getElementById('pf-aplica-municipal');
        const activo = !!chk?.checked;
        const inpAlicuota = document.getElementById('pt-municipal');
        const inpDia = document.getElementById('pt-dia-muni');
        const wrapAlicuota = document.getElementById('pt-municipal-wrap');
        const wrapDia = document.getElementById('pt-dia-muni-wrap');
        const avisoMuni = document.getElementById('pf-municipal-aviso');

        if (inpAlicuota) {
            inpAlicuota.disabled = !activo;
            inpAlicuota.style.backgroundColor = activo ? '#ffffff' : '#f1f5f9';
            inpAlicuota.style.color = activo ? '#0f172a' : '#94a3b8';
        }
        if (inpDia) {
            inpDia.disabled = !activo;
            inpDia.style.backgroundColor = activo ? '#ffffff' : '#f1f5f9';
            inpDia.style.color = activo ? '#0f172a' : '#94a3b8';
        }
        if (wrapAlicuota) wrapAlicuota.style.opacity = activo ? '1' : '0.58';
        if (wrapDia) wrapDia.style.opacity = activo ? '1' : '0.58';
        if (avisoMuni) {
            avisoMuni.style.display = activo ? 'none' : 'block';
        }
    };

    window.abrirModalPerfilFiscal = function() {
        const modal = document.getElementById('modal-contab-perfil');
        if (!modal) return;
        const p = state.perfilFiscal;
        const par = state.parametros;

        document.getElementById('pf-razon-social').value = p.razonSocial || DEFAULT_PERFIL_FISCAL.razonSocial;
        document.getElementById('pf-rif').value = p.rif || DEFAULT_PERFIL_FISCAL.rif;
        document.getElementById('pf-condicion').value = p.condicionSeniat || 'ordinario';
        document.getElementById('pf-fecha-inicio').value = p.fechaInicioContabilidad || '2027-01-01';
        document.getElementById('pf-cierre').value = p.cierreEjercicio || '12-31';

        const elDom = document.getElementById('pf-domicilio');
        if (elDom) elDom.value = p.domicilioFiscal || DEFAULT_PERFIL_FISCAL.domicilioFiscal;
        const elJur = document.getElementById('pf-jurisdiccion');
        if (elJur) elJur.value = p.jurisdiccionSeniat || DEFAULT_PERFIL_FISCAL.jurisdiccionSeniat;
        const elRub = document.getElementById('pf-rubro');
        if (elRub) elRub.value = p.rubroObjeto || DEFAULT_PERFIL_FISCAL.rubroObjeto;
        const elMuniChk = document.getElementById('pf-aplica-municipal');
        if (elMuniChk) elMuniChk.checked = p.aplicaImpuestoMunicipal === true;

        document.getElementById('pt-iva-general').value = par.alicuotaIvaGeneral ?? 16;
        document.getElementById('pt-iva-reducida').value = par.alicuotaIvaReducida ?? 8;
        document.getElementById('pt-igtf').value = par.alicuotaIgtf ?? 3;
        document.getElementById('pt-municipal').value = par.alicuotaMunicipal ?? 0;
        document.getElementById('pt-dia-iva').value = par.diaLimiteIvaOrdinario ?? 15;
        document.getElementById('pt-dia-islr').value = par.diaLimiteRetIslr ?? 10;
        document.getElementById('pt-dia-muni').value = par.diaLimiteMunicipal ?? 15;
        document.getElementById('pt-valor-ut').value = par.valorUT ?? 43;
        document.getElementById('pt-vigente-desde').value = fechaHoyISO();
        document.getElementById('pt-gaceta-ref').value = '';

        window.toggleAplicaImpuestoMunicipalUI();
        renderTramosIslrEditor(par.tramosIslrTarifa2 || DEFAULT_TRAMOS_ISLR);
        renderHistorialVigenciasModal(par.historialVigencias || []);
        modal.style.display = 'flex';
    };

    window.cerrarModalPerfilFiscal = function() {
        const modal = document.getElementById('modal-contab-perfil');
        if (modal) modal.style.display = 'none';
    };

    function renderTramosIslrEditor(tramos) {
        const cont = document.getElementById('pt-tramos-container');
        if (!cont) return;
        cont.innerHTML = tramos.map((t, idx) => `
            <div class="pt-tramo-row" style="display:grid; grid-template-columns:1fr 1fr 1fr auto; gap:6px; align-items:center; margin-bottom:6px;">
                <input type="number" step="1" class="pt-tramo-hasta" value="${t.hastaUT !== null && t.hastaUT !== undefined ? t.hastaUT : ''}" placeholder="Sin límite (vacío)" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px; font-size:12px;">
                <input type="number" step="0.1" class="pt-tramo-tasa" value="${t.tasa}" placeholder="% Tasa" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px; font-size:12px;">
                <input type="number" step="0.1" class="pt-tramo-sust" value="${t.sustraendoUT}" placeholder="Sust. UT" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px; font-size:12px;">
                <button type="button" onclick="this.parentElement.remove()" style="background:#fee2e2; color:#dc2626; border:none; padding:6px 8px; border-radius:4px; cursor:pointer;" title="Eliminar tramo">✕</button>
            </div>
        `).join('');
    }

    window.agregarTramoIslrEditor = function() {
        const cont = document.getElementById('pt-tramos-container');
        if (!cont) return;
        const div = document.createElement('div');
        div.className = 'pt-tramo-row';
        div.style.cssText = 'display:grid; grid-template-columns:1fr 1fr 1fr auto; gap:6px; align-items:center; margin-bottom:6px;';
        div.innerHTML = `
            <input type="number" step="1" class="pt-tramo-hasta" value="" placeholder="Hasta UT (vacío = ∞)" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px; font-size:12px;">
            <input type="number" step="0.1" class="pt-tramo-tasa" value="0" placeholder="% Tasa" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px; font-size:12px;">
            <input type="number" step="0.1" class="pt-tramo-sust" value="0" placeholder="Sust. UT" style="padding:6px; border:1px solid #cbd5e1; border-radius:4px; font-size:12px;">
            <button type="button" onclick="this.parentElement.remove()" style="background:#fee2e2; color:#dc2626; border:none; padding:6px 8px; border-radius:4px; cursor:pointer;">✕</button>
        `;
        cont.appendChild(div);
    };

    function renderHistorialVigenciasModal(lista) {
        const el = document.getElementById('pt-historial-vigencias');
        if (!el) return;
        if (!lista || lista.length === 0) {
            el.innerHTML = '<div style="font-size:11.5px; color:#64748b;">Sin vigencias registradas.</div>';
            return;
        }
        const sorted = [...lista].sort((a, b) => String(b.vigenteDesde || '').localeCompare(String(a.vigenteDesde || '')));
        el.innerHTML = sorted.map(v => `
            <div style="padding:6px 8px; border-bottom:1px solid #e2e8f0; font-size:11.5px;">
                <strong>Desde ${esc(v.vigenteDesde)}</strong> — ${esc(v.gaceta || 'Actualización manual')}<br>
                <span style="color:#64748b;">IVA ${v.alicuotaIvaGeneral}% | IGTF ${v.alicuotaIgtf}% | Muni ${v.alicuotaMunicipal}% | UT Bs. ${v.valorUT}</span>
            </div>
        `).join('');
    }

    window.guardarPerfilYParametrosFiscales = async function(e) {
        if (e) e.preventDefault();
        const rif = String(document.getElementById('pf-rif').value || '').trim().toUpperCase();
        const elDom = document.getElementById('pf-domicilio');
        const elJur = document.getElementById('pf-jurisdiccion');
        const elRub = document.getElementById('pf-rubro');
        const elMuniChk = document.getElementById('pf-aplica-municipal');

        const nuevoPerfil = {
            razonSocial: SecuritySanitizer.cleanText(document.getElementById('pf-razon-social').value, 160) || DEFAULT_PERFIL_FISCAL.razonSocial,
            rif: rif || DEFAULT_PERFIL_FISCAL.rif,
            terminalRif: extraerTerminalRif(rif || DEFAULT_PERFIL_FISCAL.rif),
            condicionSeniat: document.getElementById('pf-condicion').value === 'especial' ? 'especial' : 'ordinario',
            fechaInicioContabilidad: document.getElementById('pf-fecha-inicio').value || '2027-01-01',
            cierreEjercicio: SecuritySanitizer.cleanText(document.getElementById('pf-cierre').value, 10) || '12-31',
            domicilioFiscal: elDom ? (SecuritySanitizer.cleanText(elDom.value, 240) || DEFAULT_PERFIL_FISCAL.domicilioFiscal) : DEFAULT_PERFIL_FISCAL.domicilioFiscal,
            jurisdiccionSeniat: elJur ? (SecuritySanitizer.cleanText(elJur.value, 180) || DEFAULT_PERFIL_FISCAL.jurisdiccionSeniat) : DEFAULT_PERFIL_FISCAL.jurisdiccionSeniat,
            rubroObjeto: elRub ? (SecuritySanitizer.cleanText(elRub.value, 280) || DEFAULT_PERFIL_FISCAL.rubroObjeto) : DEFAULT_PERFIL_FISCAL.rubroObjeto,
            aplicaImpuestoMunicipal: elMuniChk ? !!elMuniChk.checked : false
        };

        const tramos = [];
        document.querySelectorAll('.pt-tramo-row').forEach(row => {
            const hastaRaw = row.querySelector('.pt-tramo-hasta')?.value;
            const tasa = parseNum(row.querySelector('.pt-tramo-tasa')?.value);
            const sust = parseNum(row.querySelector('.pt-tramo-sust')?.value);
            tramos.push({
                hastaUT: (hastaRaw !== '' && hastaRaw !== null) ? parseNum(hastaRaw) : null,
                tasa,
                sustraendoUT: sust
            });
        });

        const vigenteDesde = document.getElementById('pt-vigente-desde').value || fechaHoyISO();
        const gacetaRef = SecuritySanitizer.cleanText(document.getElementById('pt-gaceta-ref').value, 160) || 'Actualización Manual de Parámetros';

        const rawMuniVal = document.getElementById('pt-municipal')?.value;
        const alicuotaMuniVal = (rawMuniVal === '' || rawMuniVal === null || rawMuniVal === undefined)
            ? 0
            : Math.max(0, parseNum(rawMuniVal));

        const nuevosParametrosBase = {
            alicuotaIvaGeneral: parseNum(document.getElementById('pt-iva-general').value) || 16,
            alicuotaIvaReducida: parseNum(document.getElementById('pt-iva-reducida').value) || 8,
            alicuotaIgtf: parseNum(document.getElementById('pt-igtf').value) || 3,
            alicuotaMunicipal: alicuotaMuniVal,
            diaLimiteIvaOrdinario: Math.min(28, Math.max(1, parseInt(document.getElementById('pt-dia-iva').value || '15', 10))),
            diaLimiteRetIslr: Math.min(28, Math.max(1, parseInt(document.getElementById('pt-dia-islr').value || '10', 10))),
            diaLimiteMunicipal: Math.min(28, Math.max(1, parseInt(document.getElementById('pt-dia-muni').value || '15', 10))),
            valorUT: Math.max(0.01, parseNum(document.getElementById('pt-valor-ut').value) || 43),
            tramosIslrTarifa2: tramos.length > 0 ? tramos : DEFAULT_TRAMOS_ISLR.map(t => ({ ...t }))
        };

        const historial = Array.isArray(state.parametros.historialVigencias)
            ? [...state.parametros.historialVigencias]
            : [];
        const snapshot = {
            vigenteDesde,
            gaceta: gacetaRef,
            resumen: `IVA ${nuevosParametrosBase.alicuotaIvaGeneral}%, IGTF ${nuevosParametrosBase.alicuotaIgtf}%, Municipal ${nuevosParametrosBase.alicuotaMunicipal}%${nuevoPerfil.aplicaImpuestoMunicipal ? '' : ' (Inactivo)'}, UT Bs. ${nuevosParametrosBase.valorUT}`,
            ...structuredCloneSafe(nuevosParametrosBase)
        };
        const idxExist = historial.findIndex(h => h.vigenteDesde === vigenteDesde);
        if (idxExist >= 0) historial[idxExist] = snapshot;
        else historial.push(snapshot);

        const nuevosParametros = { ...nuevosParametrosBase, historialVigencias: historial };

        try {
            await Promise.all([
                setDoc(doc(db, 'configuracion', 'perfil_fiscal'), nuevoPerfil, { merge: true }),
                setDoc(doc(db, 'configuracion', 'parametros_tributarios'), nuevosParametros, { merge: true })
            ]);
            state.perfilFiscal = nuevoPerfil;
            state.parametros = nuevosParametros;
            await asegurarCalendarioAnio(state.anio, true);
            window.cerrarModalPerfilFiscal();
            renderTodoContabilidad();
            if (typeof window.actualizarCentroAlertas === 'function') window.actualizarCentroAlertas();
            toast('success', 'Perfil y Parámetros Fiscales guardados');
        } catch (err) {
            console.error(err);
            alert('Error guardando configuración fiscal: ' + err.message);
        }
    };

    // =====================================================================
    // ✏️ MINI-MODAL: RETENCIÓN MANUAL POR FACTURA (BLOQUE 3)
    // =====================================================================
    window.abrirModalRetencionManual = function(docId) {
        const fac = state.facturasList.find(f => f.id === docId);
        if (!fac) return;
        const reg = construirRegistroVentaFiscal(fac);
        if (!reg) return;

        document.getElementById('ret-man-doc-id').value = docId;
        document.getElementById('ret-man-info').innerHTML = `
            <strong>Factura #${esc(reg.nroFactura)}</strong> • ${esc(reg.cliente)}<br>
            <span>Base Imponible: <strong>${fmtBs(reg.baseImponibleBs)}</strong> • Débito Fiscal IVA: <strong id="ret-man-debito-ref" data-debito="${reg.debitoFiscalBs}" data-base="${reg.baseImponibleBs}">${fmtBs(reg.debitoFiscalBs)}</strong></span>
        `;

        const r = reg.retencion;
        document.getElementById('ret-man-retiene').value = r.retiene ? 'si' : 'no';
        const pct = r.pctIva || 75;
        const selPct = document.getElementById('ret-man-pct-tipo');
        const customPct = document.getElementById('ret-man-pct-custom');
        if (pct === 75 || pct === 100) {
            selPct.value = String(pct);
            customPct.style.display = 'none';
            customPct.value = String(pct);
        } else {
            selPct.value = 'custom';
            customPct.style.display = 'block';
            customPct.value = String(pct || 75);
        }

        document.getElementById('ret-man-monto-iva').value = (r.ivaRetenidoBs || 0).toFixed(2);
        document.getElementById('ret-man-comprobante').value = r.nroComprobante || '';
        document.getElementById('ret-man-monto-islr').value = (r.islrRetenidoBs || 0).toFixed(2);
        document.getElementById('ret-man-link-pdf').value = r.linkPdf || '';
        document.getElementById('ret-man-nota').value = r.nota || '';

        window.actualizarCamposRetencionManual();
        document.getElementById('modal-contab-retencion').style.display = 'flex';
    };

    window.cerrarModalRetencionManual = function() {
        const m = document.getElementById('modal-contab-retencion');
        if (m) m.style.display = 'none';
    };

    window.actualizarCamposRetencionManual = function(recalcularMonto = false) {
        const retiene = document.getElementById('ret-man-retiene')?.value === 'si';
        const bloque = document.getElementById('ret-man-campos-si');
        if (bloque) bloque.style.display = retiene ? 'block' : 'none';

        const selPct = document.getElementById('ret-man-pct-tipo')?.value || '75';
        const customPct = document.getElementById('ret-man-pct-custom');
        if (customPct) customPct.style.display = selPct === 'custom' ? 'block' : 'none';

        if (recalcularMonto && retiene) {
            const debito = parseNum(document.getElementById('ret-man-debito-ref')?.getAttribute('data-debito'));
            const pct = selPct === 'custom' ? parseNum(customPct?.value) : parseNum(selPct);
            document.getElementById('ret-man-monto-iva').value = round2(debito * (pct / 100)).toFixed(2);
        }
    };

    window.guardarRetencionManual = async function(e) {
        if (e) e.preventDefault();
        const docId = document.getElementById('ret-man-doc-id').value;
        if (!docId) return;

        const retiene = document.getElementById('ret-man-retiene').value === 'si';
        const selPct = document.getElementById('ret-man-pct-tipo').value;
        const pct = retiene ? (selPct === 'custom' ? parseNum(document.getElementById('ret-man-pct-custom').value) : parseNum(selPct)) : 0;

        const payload = {
            overrideActivo: true,
            retiene,
            porcentajeIva: pct,
            montoIvaRetenidoBs: retiene ? round2(parseNum(document.getElementById('ret-man-monto-iva').value)) : 0,
            nroComprobante: retiene ? SecuritySanitizer.cleanText(document.getElementById('ret-man-comprobante').value, 60) : '',
            montoIslrRetenidoBs: retiene ? round2(parseNum(document.getElementById('ret-man-monto-islr').value)) : 0,
            linkPdf: retiene ? SecuritySanitizer.cleanText(document.getElementById('ret-man-link-pdf').value, 600) : '',
            nota: SecuritySanitizer.cleanNote(document.getElementById('ret-man-nota').value, 300),
            actualizadoEn: new Date().toISOString()
        };

        try {
            await updateDoc(doc(db, 'facturas', docId), { retencionManual: payload });
            const idx = state.facturasList.findIndex(f => f.id === docId);
            if (idx >= 0) state.facturasList[idx].retencionManual = payload;
            if (window.facturasDBLocal && window.facturasDBLocal[docId]) {
                window.facturasDBLocal[docId].retencionManual = payload;
            }
            window.cerrarModalRetencionManual();
            renderTodoContabilidad();
            toast('success', 'Retención guardada en la factura');
        } catch (err) {
            console.error(err);
            alert('Error guardando retención: ' + err.message);
        }
    };

    window.quitarOverrideRetencionManual = async function() {
        const docId = document.getElementById('ret-man-doc-id').value;
        if (!docId) return;
        try {
            await updateDoc(doc(db, 'facturas', docId), { retencionManual: null });
            const idx = state.facturasList.findIndex(f => f.id === docId);
            if (idx >= 0) delete state.facturasList[idx].retencionManual;
            window.cerrarModalRetencionManual();
            renderTodoContabilidad();
            toast('info', 'Se restauró el cruce automático para esta factura');
        } catch (err) {
            alert('Error: ' + err.message);
        }
    };

    // =====================================================================
    // 📘 MODAL: REGISTRAR / EDITAR FACTURA FISCAL O REPORTE Z (BLOQUE 4)
    // =====================================================================
    window.abrirModalVentaFiscal = function(docId = '') {
        const modal = document.getElementById('modal-contab-venta-fiscal');
        if (!modal) return;
        const titulo = document.getElementById('vf-modal-titulo');
        const param = obtenerParametrosPeriodoActual();

        if (docId) {
            const fac = state.facturasList.find(f => f.id === docId);
            if (!fac) return;
            const reg = construirRegistroVentaFiscal(fac);
            if (titulo) titulo.innerHTML = `<i class="fas fa-edit"></i> Corregir Datos Fiscales (#${esc(fac.nro)})`;
            document.getElementById('vf-doc-id').value = docId;
            document.getElementById('vf-fecha').value = reg?.fechaInfo?.iso || `${state.anio}-${state.mes}-01`;
            document.getElementById('vf-tipo').value = fac.esFiscal === false ? 'nota_entrega' : (fac.tipoDocumento === 'Reporte Z' ? 'Reporte Z' : 'Factura Fiscal');
            document.getElementById('vf-rif').value = fac.rif || '';
            document.getElementById('vf-cliente').value = fac.cliente || '';
            document.getElementById('vf-nro').value = fac.nro || '';
            document.getElementById('vf-nro-control').value = fac.nroControl || '';
            document.getElementById('vf-alicuota').value = reg?.alicuota ?? param.alicuotaIvaGeneral;
            document.getElementById('vf-exento').value = (reg?.exentoBs ?? 0).toFixed(2);
            document.getElementById('vf-base').value = (reg?.baseImponibleBs ?? 0).toFixed(2);
            document.getElementById('vf-debito').value = (reg?.debitoFiscalBs ?? 0).toFixed(2);
            document.getElementById('vf-total').value = (reg?.totalConIvaBs ?? 0).toFixed(2);
            document.getElementById('vf-igtf').value = (reg?.igtfPercibidoBs ?? 0).toFixed(2);
            document.getElementById('vf-tasa').value = (reg?.tasaUsada ?? state.tasaBCVViva ?? 1).toFixed(2);
        } else {
            if (titulo) titulo.innerHTML = `<i class="fas fa-plus-circle"></i> Registrar Factura Fiscal / Reporte Z`;
            document.getElementById('vf-doc-id').value = '';
            document.getElementById('vf-fecha').value = `${state.anio}-${state.mes}-01`;
            document.getElementById('vf-tipo').value = 'Factura Fiscal';
            document.getElementById('vf-rif').value = '';
            document.getElementById('vf-cliente').value = '';
            document.getElementById('vf-nro').value = '';
            document.getElementById('vf-nro-control').value = '';
            document.getElementById('vf-alicuota').value = param.alicuotaIvaGeneral ?? 16;
            document.getElementById('vf-exento').value = '0.00';
            document.getElementById('vf-base').value = '0.00';
            document.getElementById('vf-debito').value = '0.00';
            document.getElementById('vf-total').value = '0.00';
            document.getElementById('vf-igtf').value = '0.00';
            document.getElementById('vf-tasa').value = (state.tasaBCVViva || 1).toFixed(2);
        }
        modal.style.display = 'flex';
    };

    window.cerrarModalVentaFiscal = function() {
        const m = document.getElementById('modal-contab-venta-fiscal');
        if (m) m.style.display = 'none';
    };

    window.recalcularVentaFiscalModal = function(origen = 'base') {
        const alic = parseNum(document.getElementById('vf-alicuota').value);
        const exento = parseNum(document.getElementById('vf-exento').value);

        if (origen === 'total') {
            const total = parseNum(document.getElementById('vf-total').value);
            const gravTotal = Math.max(0, total - exento);
            const base = round2(gravTotal / (1 + alic / 100));
            const deb = round2(gravTotal - base);
            document.getElementById('vf-base').value = base.toFixed(2);
            document.getElementById('vf-debito').value = deb.toFixed(2);
        } else {
            const base = parseNum(document.getElementById('vf-base').value);
            const deb = round2(base * (alic / 100));
            const tot = round2(base + deb + exento);
            document.getElementById('vf-debito').value = deb.toFixed(2);
            document.getElementById('vf-total').value = tot.toFixed(2);
        }
    };

    window.guardarVentaFiscalModal = async function(e) {
        if (e) e.preventDefault();
        const docId = document.getElementById('vf-doc-id').value;
        const fechaISO = document.getElementById('vf-fecha').value;
        const fInfo = parseFechaContable(fechaISO);
        if (!fInfo) { alert('Fecha inválida.'); return; }

        const tipoSel = document.getElementById('vf-tipo').value;
        const esFiscal = tipoSel !== 'nota_entrega';
        const nro = SecuritySanitizer.cleanText(document.getElementById('vf-nro').value, 40);
        const nroControl = SecuritySanitizer.cleanText(document.getElementById('vf-nro-control').value, 40);
        const rif = SecuritySanitizer.cleanText(document.getElementById('vf-rif').value, 30).toUpperCase();
        const cliente = SecuritySanitizer.cleanText(document.getElementById('vf-cliente').value, 140);
        const alicuotaIva = parseNum(document.getElementById('vf-alicuota').value);
        const exentoBs = round2(parseNum(document.getElementById('vf-exento').value));
        const baseImponibleBs = round2(parseNum(document.getElementById('vf-base').value));
        const debitoFiscalBs = round2(parseNum(document.getElementById('vf-debito').value));
        const totalConIvaBs = round2(parseNum(document.getElementById('vf-total').value));
        const igtfPercibidoBs = round2(parseNum(document.getElementById('vf-igtf').value));
        const tasaBcvFiscal = round4(parseNum(document.getElementById('vf-tasa').value)) || 1;

        if (!nro) { alert('El N° de Factura / Reporte Z es obligatorio.'); return; }

        try {
            if (docId) {
                const upd = {
                    nro,
                    nroControl,
                    rif,
                    cliente,
                    fecha: fInfo.dmy,
                    fechaEmision: fInfo.iso,
                    esFiscal,
                    tipoDocumento: esFiscal ? tipoSel : 'NOTA DE ENTREGA',
                    alicuotaIva,
                    exentoBs,
                    baseImponibleBs,
                    debitoFiscalBs,
                    totalConIvaBs,
                    igtfPercibidoBs,
                    tasaBcvFiscal
                };
                await updateDoc(doc(db, 'facturas', docId), upd);
                const idx = state.facturasList.findIndex(f => f.id === docId);
                if (idx >= 0) Object.assign(state.facturasList[idx], upd);
            } else {
                const nuevoObj = {
                    nro,
                    nroControl,
                    rif,
                    cliente,
                    direccion: '',
                    telefono: '',
                    fecha: fInfo.dmy,
                    fechaEmision: fInfo.iso,
                    esFiscal,
                    tipoDocumento: esFiscal ? tipoSel : 'NOTA DE ENTREGA',
                    moneda: 'VES',
                    simbolo: 'Bs',
                    tasa: tasaBcvFiscal,
                    tasaBcvFiscal,
                    alicuotaIva,
                    exentoBs,
                    baseImponibleBs,
                    debitoFiscalBs,
                    totalConIvaBs,
                    igtfPercibidoBs,
                    subtotal: round2(baseImponibleBs + exentoBs),
                    descuento: 0,
                    iva: debitoFiscalBs,
                    total: totalConIvaBs,
                    estatusComercial: 'Pagado y Despachado',
                    items: [{ cantidad: 1, descripcion: tipoSel === 'Reporte Z' ? `Resumen Fiscal ${tipoSel} #${nro}` : `Venta Fiscal #${nro}`, precioUnitario: round2(baseImponibleBs + exentoBs), descuento: 0 }],
                    origenContabilidad: true,
                    timestamp: Date.now()
                };
                const ref = await addDoc(collection(db, 'facturas'), nuevoObj);
                state.facturasList.push({ id: ref.id, ...nuevoObj });
            }

            window.cerrarModalVentaFiscal();
            renderTodoContabilidad();
            if (typeof window.cargarHistorialFacturas === 'function') window.cargarHistorialFacturas();
            toast('success', esFiscal ? 'Factura Fiscal guardada' : 'Documento excluido como N/E');
        } catch (err) {
            console.error(err);
            alert('Error guardando datos fiscales: ' + err.message);
        }
    };

    // =====================================================================
    // 📗 MODAL: REGISTRAR / EDITAR COMPRA FISCAL O DUA (BLOQUE 4)
    // =====================================================================
    window.abrirModalCompraFiscal = function(docId = '') {
        const modal = document.getElementById('modal-contab-compra');
        if (!modal) return;
        const param = obtenerParametrosPeriodoActual();

        if (docId) {
            const comp = state.comprasList.find(c => c.id === docId);
            if (!comp) return;
            document.getElementById('cf-modal-titulo').innerHTML = '<i class="fas fa-edit"></i> Editar Compra / Planilla Fiscal';
            document.getElementById('cf-doc-id').value = docId;
            document.getElementById('cf-fecha').value = parseFechaContable(comp.fecha)?.iso || `${state.anio}-${state.mes}-01`;
            document.getElementById('cf-rif').value = comp.rifProveedor || '';
            document.getElementById('cf-razon').value = comp.razonSocial || '';
            document.getElementById('cf-nro-fac').value = comp.nroFactura || '';
            document.getElementById('cf-nro-ctrl').value = comp.nroControl || '';
            document.getElementById('cf-tipo').value = comp.tipo || 'Compra Nacional';
            document.getElementById('cf-total').value = parseNum(comp.totalConIvaBs).toFixed(2);
            document.getElementById('cf-exento').value = parseNum(comp.montoExentoBs).toFixed(2);
            document.getElementById('cf-base').value = parseNum(comp.baseImponibleBs).toFixed(2);
            document.getElementById('cf-alicuota').value = comp.alicuotaIva ?? param.alicuotaIvaGeneral;
            document.getElementById('cf-credito').value = parseNum(comp.creditoFiscalBs).toFixed(2);
            document.getElementById('cf-cat-islr').value = comp.categoriaIslr || 'Costo de Mercancía / Repuestos';
            document.getElementById('cf-ret-islr').value = parseNum(comp.retencionIslrPracticadaBs).toFixed(2);
            document.getElementById('cf-nota').value = comp.notas ?? comp.nota ?? '';
        } else {
            document.getElementById('cf-modal-titulo').innerHTML = '<i class="fas fa-plus-circle"></i> Registrar Factura de Compra / Importación Fiscal';
            document.getElementById('cf-doc-id').value = '';
            document.getElementById('cf-fecha').value = `${state.anio}-${state.mes}-01`;
            document.getElementById('cf-rif').value = '';
            document.getElementById('cf-razon').value = '';
            document.getElementById('cf-nro-fac').value = '';
            document.getElementById('cf-nro-ctrl').value = '';
            document.getElementById('cf-tipo').value = 'Compra Nacional';
            document.getElementById('cf-total').value = '';
            document.getElementById('cf-exento').value = '0.00';
            document.getElementById('cf-base').value = '';
            document.getElementById('cf-alicuota').value = param.alicuotaIvaGeneral ?? 16;
            document.getElementById('cf-credito').value = '';
            document.getElementById('cf-cat-islr').value = 'Costo de Mercancía / Repuestos';
            document.getElementById('cf-ret-islr').value = '0.00';
            document.getElementById('cf-nota').value = '';
        }
        modal.style.display = 'flex';
    };

    window.cerrarModalCompraFiscal = function() {
        const m = document.getElementById('modal-contab-compra');
        if (m) m.style.display = 'none';
    };

    window.alCambiarFechaCompraFiscal = function() {
        const f = document.getElementById('cf-fecha')?.value;
        if (!f) return;
        const p = obtenerParametrosVigentesParaFecha(f);
        const elAlic = document.getElementById('cf-alicuota');
        if (elAlic) elAlic.value = p.alicuotaIvaGeneral ?? 16;
        window.recalcularCompraFiscal('base');
    };

    window.recalcularCompraFiscal = function(origen = 'base') {
        const alic = parseNum(document.getElementById('cf-alicuota')?.value);
        const exento = parseNum(document.getElementById('cf-exento')?.value);

        if (origen === 'total') {
            const total = parseNum(document.getElementById('cf-total')?.value);
            const gravTotal = Math.max(0, total - exento);
            const base = round2(gravTotal / (1 + alic / 100));
            const cred = round2(gravTotal - base);
            document.getElementById('cf-base').value = base.toFixed(2);
            document.getElementById('cf-credito').value = cred.toFixed(2);
        } else if (origen === 'base') {
            const base = parseNum(document.getElementById('cf-base')?.value);
            const cred = round2(base * (alic / 100));
            const total = round2(base + cred + exento);
            document.getElementById('cf-credito').value = cred.toFixed(2);
            document.getElementById('cf-total').value = total.toFixed(2);
        } else if (origen === 'credito') {
            const base = parseNum(document.getElementById('cf-base')?.value);
            const cred = parseNum(document.getElementById('cf-credito')?.value);
            document.getElementById('cf-total').value = round2(base + cred + exento).toFixed(2);
        }
    };

    window.guardarCompraFiscal = async function(e) {
        if (e) e.preventDefault();
        const docId = document.getElementById('cf-doc-id').value;
        const fecha = document.getElementById('cf-fecha').value;
        const rifProveedor = SecuritySanitizer.cleanText(document.getElementById('cf-rif').value, 30).toUpperCase();
        const razonSocial = SecuritySanitizer.cleanText(document.getElementById('cf-razon').value, 160);
        const nroFactura = SecuritySanitizer.cleanText(document.getElementById('cf-nro-fac').value, 50);
        const nroControl = SecuritySanitizer.cleanText(document.getElementById('cf-nro-ctrl').value, 50);
        const tipo = document.getElementById('cf-tipo').value;
        const totalConIvaBs = round2(parseNum(document.getElementById('cf-total').value));
        const montoExentoBs = round2(parseNum(document.getElementById('cf-exento').value));
        const baseImponibleBs = round2(parseNum(document.getElementById('cf-base').value));
        const alicuotaIva = parseNum(document.getElementById('cf-alicuota').value);
        const creditoFiscalBs = round2(parseNum(document.getElementById('cf-credito').value));
        const categoriaIslr = document.getElementById('cf-cat-islr').value;
        const retencionIslrPracticadaBs = round2(parseNum(document.getElementById('cf-ret-islr').value));
        const nota = SecuritySanitizer.cleanNote(document.getElementById('cf-nota').value, 300);

        if (!fecha || !rifProveedor || !razonSocial || !nroFactura) {
            alert('Completa Fecha, RIF Proveedor, Razón Social y N° Factura / DUA.');
            return;
        }

        const data = {
            fecha,
            rifProveedor,
            razonSocial,
            nroFactura,
            nroControl,
            tipo,
            totalConIvaBs,
            montoExentoBs,
            baseImponibleBs,
            alicuotaIva,
            creditoFiscalBs,
            categoriaIslr,
            retencionIvaPracticadaBs: 0,
            retencionIslrPracticadaBs,
            nota,
            notas: nota,
            actualizadoEn: new Date().toISOString()
        };

        try {
            if (docId) {
                await updateDoc(doc(db, 'compras_fiscales', docId), data);
                const idx = state.comprasList.findIndex(c => c.id === docId);
                if (idx >= 0) state.comprasList[idx] = { id: docId, ...data };
            } else {
                data.timestamp = Date.now();
                const ref = await addDoc(collection(db, 'compras_fiscales'), data);
                state.comprasList.push({ id: ref.id, ...data });
            }
            window.cerrarModalCompraFiscal();
            renderTodoContabilidad();
            toast('success', 'Compra fiscal guardada');
        } catch (err) {
            console.error(err);
            alert('Error guardando compra fiscal: ' + err.message);
        }
    };

    window.eliminarCompraFiscal = async function(docId) {
        if (!confirm('¿Eliminar esta factura de compra / importación del Libro de Compras?')) return;
        try {
            await deleteDoc(doc(db, 'compras_fiscales', docId));
            state.comprasList = state.comprasList.filter(c => c.id !== docId);
            renderTodoContabilidad();
            toast('info', 'Registro eliminado del Libro de Compras');
        } catch (err) {
            alert('Error al eliminar: ' + err.message);
        }
    };

    // =====================================================================
    // 💾 PERSISTIR EXCEDENTE DE CRÉDITO FISCAL Y COPIADO
    // =====================================================================
    window.copiarMontoContabilidad = function(valorStr, btnEl) {
        copiarTexto(valorStr, btnEl);
    };

    window.guardarExcedenteAnteriorPeriodo = async function() {
        const val = round2(parseNum(document.getElementById('contab-excedente-anterior-input')?.value));
        const periodoKey = `${state.anio}-${state.mes}`;
        const prev = state.saldosPeriodos[periodoKey] || {};
        // Recalcular excedente siguiente para arrastrar
        const payload = {
            ...prev,
            periodo: periodoKey,
            excedenteCreditoAnteriorBs: val,
            actualizadoEn: new Date().toISOString()
        };
        state.saldosPeriodos[periodoKey] = payload;
        const resumen = calcularResumenFiscalMes(state.anio, state.mes);
        payload.excedenteSiguienteCalculadoBs = resumen.iva.excedenteATrasladarFirmeBs;
        try {
            await setDoc(doc(db, 'contabilidad_saldos', periodoKey), payload, { merge: true });
            renderTodoContabilidad();
            toast('success', 'Excedente anterior guardado', `${fmtBs(val)} en ${periodoKey}`);
        } catch (err) {
            alert('Error guardando excedente: ' + err.message);
        }
    };

    // =====================================================================
    // 📥 EXPORTACIÓN CSV / EXCEL Y PAQUETE CONTABLE PDF (BLOQUE 4)
    // =====================================================================
    function descargarCSV(nombreArchivo, filas) {
        const escaparCelda = (c) => {
            const s = String(c ?? '');
            if (/[;"\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
            return s;
        };
        const csvContent = '\uFEFF' + filas.map(fila => fila.map(escaparCelda).join(';')).join('\r\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = nombreArchivo;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 500);
    }

    window.exportarLibroVentasCSV = function() {
        const res = calcularResumenFiscalMes(state.anio, state.mes);
        const mesNombre = MESES_NOMBRE[parseInt(state.mes, 10) - 1] || state.mes;
        const filas = [
            [`LIBRO DE VENTAS FISCALES — ${state.perfilFiscal.razonSocial} (${state.perfilFiscal.rif})`],
            [`Período: ${mesNombre} ${state.anio} | Moneda: Bolívares (Bs)`],
            [],
            [
                'N° Operación', 'Fecha', 'RIF Cliente', 'Nombre / Razón Social', 'N° Factura Fiscal',
                'N° Control', 'Total Ventas con IVA (Bs)', 'Ventas Exentas (Bs)', 'Base Imponible (Bs)',
                '% Alícuota', 'Débito Fiscal IVA (Bs)', '% Ret.', 'IVA Retenido por Cliente (Bs)',
                'N° Comprobante', 'IGTF Percibido (Bs)', 'Auditoría'
            ]
        ];
        res.ventas.forEach((v, idx) => {
            filas.push([
                idx + 1,
                v.fechaInfo.dmy,
                v.rif,
                v.cliente,
                v.nroFactura,
                v.nroControl,
                v.totalConIvaBs.toFixed(2),
                v.exentoBs.toFixed(2),
                v.baseImponibleBs.toFixed(2),
                `${v.alicuota}%`,
                v.debitoFiscalBs.toFixed(2),
                v.retencion.retiene ? `${v.retencion.pctIva}%` : '0%',
                v.retencion.ivaRetenidoBs.toFixed(2),
                v.retencion.nroComprobante || '',
                v.igtfPercibidoBs.toFixed(2),
                v.esAnulada ? 'ANULADA' : (v.auditoria.ok ? 'OK' : [...v.auditoria.errores, ...v.auditoria.advertencias].join(' | '))
            ]);
        });
        filas.push([
            '', '', '', 'TOTALES DEL MES', '', '',
            res.iva.totalVentasConIvaBs.toFixed(2),
            res.iva.ventasExentasBs.toFixed(2),
            res.iva.ventasGravadasBaseBs.toFixed(2),
            '',
            res.iva.debitoFiscalBs.toFixed(2),
            '',
            res.iva.totalRetencionesIvaBs.toFixed(2),
            '',
            res.retPracticadasYIgtf.igtfPercibidoBs.toFixed(2),
            ''
        ]);
        descargarCSV(`Libro_Ventas_${state.perfilFiscal.rif}_${state.anio}_${state.mes}.csv`, filas);
        toast('success', 'Libro de Ventas exportado (.csv)');
    };

    window.exportarLibroComprasCSV = function() {
        const res = calcularResumenFiscalMes(state.anio, state.mes);
        const mesNombre = MESES_NOMBRE[parseInt(state.mes, 10) - 1] || state.mes;
        const filas = [
            [`LIBRO DE COMPRAS FISCALES — ${state.perfilFiscal.razonSocial} (${state.perfilFiscal.rif})`],
            [`Período: ${mesNombre} ${state.anio} | Moneda: Bolívares (Bs)`],
            [],
            [
                'N° Operación', 'Fecha', 'RIF Proveedor', 'Razón Social', 'N° Factura / DUA',
                'N° Control', 'Tipo', 'Total con IVA (Bs)', 'Monto Exento (Bs)',
                'Base Imponible (Bs)', '% Alícuota', 'Crédito Fiscal (Bs)', 'Categoría Deducible ISLR'
            ]
        ];
        res.compras.forEach((c, idx) => {
            filas.push([
                idx + 1,
                c.fechaInfo.dmy,
                c.rifProveedor,
                c.razonSocial,
                c.nroFactura,
                c.nroControl,
                c.tipo,
                c.totalConIvaBs.toFixed(2),
                c.montoExentoBs.toFixed(2),
                c.baseImponibleBs.toFixed(2),
                `${c.alicuotaIva}%`,
                c.creditoFiscalBs.toFixed(2),
                c.categoriaIslr
            ]);
        });
        filas.push([
            '', '', '', 'TOTALES DEL MES', '', '', '',
            res.iva.totalComprasConIvaBs.toFixed(2),
            res.iva.comprasExentasBs.toFixed(2),
            res.iva.comprasGravadasBaseBs.toFixed(2),
            '',
            res.iva.creditoFiscalBs.toFixed(2),
            ''
        ]);
        descargarCSV(`Libro_Compras_${state.perfilFiscal.rif}_${state.anio}_${state.mes}.csv`, filas);
        toast('success', 'Libro de Compras exportado (.csv)');
    };

    window.generarPaqueteContableMes = function() {
        const res = calcularResumenFiscalMes(state.anio, state.mes);
        const mesNombre = MESES_NOMBRE[parseInt(state.mes, 10) - 1] || state.mes;
        const p = state.perfilFiscal;

        const ventasRows = res.ventas.map((v, i) => `
            <tr>
                <td>${i + 1}</td>
                <td>${esc(v.fechaInfo.dmy)}</td>
                <td>${esc(v.rif)}</td>
                <td>${esc(v.cliente)}</td>
                <td>${esc(v.nroFactura)}</td>
                <td>${esc(v.nroControl || '—')}</td>
                <td style="text-align:right;">${fmtNum(v.totalConIvaBs)}</td>
                <td style="text-align:right;">${fmtNum(v.exentoBs)}</td>
                <td style="text-align:right;">${fmtNum(v.baseImponibleBs)}</td>
                <td style="text-align:right;">${fmtNum(v.debitoFiscalBs)}</td>
                <td style="text-align:right;">${fmtNum(v.retencion.ivaRetenidoBs)}</td>
            </tr>
        `).join('') || '<tr><td colspan="11" style="text-align:center;">Sin facturas fiscales en el período.</td></tr>';

        const comprasRows = res.compras.map((c, i) => `
            <tr>
                <td>${i + 1}</td>
                <td>${esc(c.fechaInfo.dmy)}</td>
                <td>${esc(c.rifProveedor)}</td>
                <td>${esc(c.razonSocial)}</td>
                <td>${esc(c.nroFactura)}</td>
                <td>${esc(c.nroControl || '—')}</td>
                <td>${esc(c.tipo)}</td>
                <td style="text-align:right;">${fmtNum(c.totalConIvaBs)}</td>
                <td style="text-align:right;">${fmtNum(c.montoExentoBs)}</td>
                <td style="text-align:right;">${fmtNum(c.baseImponibleBs)}</td>
                <td style="text-align:right;">${fmtNum(c.creditoFiscalBs)}</td>
            </tr>
        `).join('') || '<tr><td colspan="11" style="text-align:center;">Sin compras fiscales en el período.</td></tr>';

        const retRows = res.ventas.filter(v => !v.esAnulada && v.retencion.retiene).map(v => `
            <tr>
                <td>#${esc(v.nroFactura)}</td>
                <td>${esc(v.fechaInfo.dmy)}</td>
                <td>${esc(v.rif)} — ${esc(v.cliente)}</td>
                <td>${v.retencion.pctIva}%</td>
                <td style="text-align:right;">${fmtBs(v.retencion.ivaRetenidoBs)}</td>
                <td>${esc(v.retencion.nroComprobante || 'Pendiente')}</td>
                <td>${v.retencion.linkPdf ? `<a href="${esc(v.retencion.linkPdf)}" target="_blank">${esc(v.retencion.linkPdf)}</a>` : 'Sin PDF archivado'}</td>
            </tr>
        `).join('') || '<tr><td colspan="7" style="text-align:center;">Sin retenciones registradas en el período.</td></tr>';

        const docHtml = `
            <div style="font-family:Arial, sans-serif; color:#1e293b; max-width:980px; margin:0 auto; padding:20px; background:#fff;">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; border-bottom:3px solid #385723; padding-bottom:12px; margin-bottom:16px;">
                    <div>
                        <h2 style="margin:0; color:#385723; font-size:19px;">PAQUETE CONTABLE Y FISCAL DEL MES</h2>
                        <div style="font-size:13px; font-weight:bold; margin-top:4px;">${esc(p.razonSocial)} • RIF: ${esc(p.rif)} (Terminal ${esc(p.terminalRif)})</div>
                        <div style="font-size:11.5px; color:#475569;">Condición SENIAT: ${p.condicionSeniat === 'especial' ? 'Sujeto Pasivo Especial' : 'Contribuyente Ordinario'}</div>
                    </div>
                    <div style="text-align:right;">
                        <div style="font-size:15px; font-weight:bold; color:#385723;">${esc(mesNombre)} ${state.anio}</div>
                        <div style="font-size:11px; color:#64748b;">Emitido: ${new Date().toLocaleDateString('es-VE')}</div>
                    </div>
                </div>

                <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:10px; margin-bottom:16px;">
                    <div style="border:1px solid #cbd5e1; border-radius:6px; padding:10px;">
                        <div style="font-size:10.5px; color:#64748b; text-transform:uppercase;">Débito Fiscal (Ventas)</div>
                        <strong style="font-size:14px;">${fmtBs(res.iva.debitoFiscalBs)}</strong>
                    </div>
                    <div style="border:1px solid #cbd5e1; border-radius:6px; padding:10px;">
                        <div style="font-size:10.5px; color:#64748b; text-transform:uppercase;">Crédito + Exc. Ant.</div>
                        <strong style="font-size:14px;">${fmtBs(res.iva.creditoFiscalBs + res.iva.excedenteAnteriorBs)}</strong>
                    </div>
                    <div style="border:1px solid #cbd5e1; border-radius:6px; padding:10px;">
                        <div style="font-size:10.5px; color:#64748b; text-transform:uppercase;">Ret. IVA Archivadas</div>
                        <strong style="font-size:14px; color:#166534;">${fmtBs(res.iva.retIvaConPdfBs)}</strong>
                    </div>
                    <div style="border:1px solid #86efac; background:#f0fdf4; border-radius:6px; padding:10px;">
                        <div style="font-size:10.5px; color:#166534; text-transform:uppercase;">${res.iva.ivaNetoAPagarFirmeBs > 0 ? 'IVA Neto a Pagar' : 'Excedente a Trasladar'}</div>
                        <strong style="font-size:14px; color:#166534;">${fmtBs(res.iva.ivaNetoAPagarFirmeBs > 0 ? res.iva.ivaNetoAPagarFirmeBs : res.iva.excedenteATrasladarFirmeBs)}</strong>
                    </div>
                </div>

                <h3 style="color:#385723; font-size:14px; margin:14px 0 6px 0;">1. Libro de Ventas Fiscales (Bs)</h3>
                <table style="width:100%; border-collapse:collapse; font-size:10px; margin-bottom:14px;">
                    <thead>
                        <tr style="background:#385723; color:#fff;">
                            <th style="padding:5px;">N°</th><th>Fecha</th><th>RIF</th><th>Cliente</th><th>Factura</th><th>Control</th>
                            <th style="text-align:right;">Total Bs</th><th style="text-align:right;">Exento</th><th style="text-align:right;">Base Imp.</th><th style="text-align:right;">Débito IVA</th><th style="text-align:right;">Ret. IVA</th>
                        </tr>
                    </thead>
                    <tbody>${ventasRows}</tbody>
                    <tfoot>
                        <tr style="background:#e2f0d9; font-weight:bold;">
                            <td colspan="6" style="padding:5px; text-align:right;">TOTALES:</td>
                            <td style="text-align:right; padding:5px;">${fmtNum(res.iva.totalVentasConIvaBs)}</td>
                            <td style="text-align:right; padding:5px;">${fmtNum(res.iva.ventasExentasBs)}</td>
                            <td style="text-align:right; padding:5px;">${fmtNum(res.iva.ventasGravadasBaseBs)}</td>
                            <td style="text-align:right; padding:5px;">${fmtNum(res.iva.debitoFiscalBs)}</td>
                            <td style="text-align:right; padding:5px;">${fmtNum(res.iva.totalRetencionesIvaBs)}</td>
                        </tr>
                    </tfoot>
                </table>

                <h3 style="color:#385723; font-size:14px; margin:14px 0 6px 0;">2. Libro de Compras Fiscales (Bs)</h3>
                <table style="width:100%; border-collapse:collapse; font-size:10px; margin-bottom:14px;">
                    <thead>
                        <tr style="background:#385723; color:#fff;">
                            <th style="padding:5px;">N°</th><th>Fecha</th><th>RIF</th><th>Proveedor</th><th>Factura/DUA</th><th>Control</th><th>Tipo</th>
                            <th style="text-align:right;">Total Bs</th><th style="text-align:right;">Exento</th><th style="text-align:right;">Base Imp.</th><th style="text-align:right;">Crédito IVA</th>
                        </tr>
                    </thead>
                    <tbody>${comprasRows}</tbody>
                    <tfoot>
                        <tr style="background:#e2f0d9; font-weight:bold;">
                            <td colspan="7" style="padding:5px; text-align:right;">TOTALES:</td>
                            <td style="text-align:right; padding:5px;">${fmtNum(res.iva.totalComprasConIvaBs)}</td>
                            <td style="text-align:right; padding:5px;">${fmtNum(res.iva.comprasExentasBs)}</td>
                            <td style="text-align:right; padding:5px;">${fmtNum(res.iva.comprasGravadasBaseBs)}</td>
                            <td style="text-align:right; padding:5px;">${fmtNum(res.iva.creditoFiscalBs)}</td>
                        </tr>
                    </tfoot>
                </table>

                <h3 style="color:#385723; font-size:14px; margin:14px 0 6px 0;">3. Relación de Retenciones de IVA Recibidas y Enlaces PDF</h3>
                <table style="width:100%; border-collapse:collapse; font-size:10px;">
                    <thead>
                        <tr style="background:#1d6fa5; color:#fff;">
                            <th style="padding:5px;">Factura</th><th>Fecha</th><th>Cliente Agente</th><th>% Ret.</th><th style="text-align:right;">IVA Retenido</th><th>N° Comprobante</th><th>Enlace PDF</th>
                        </tr>
                    </thead>
                    <tbody>${retRows}</tbody>
                </table>
            </div>
        `;

        if (typeof window.esPWAoMovil === 'function' && window.esPWAoMovil() && typeof window.abrirVisorDocumentoPWA === 'function') {
            window.abrirVisorDocumentoPWA({
                titulo: `Paquete Contable ${mesNombre} ${state.anio}`,
                htmlContenido: docHtml,
                nombreArchivo: `Paquete_Contable_FB_${mesNombre}_${state.anio}.pdf`,
                esTicket58: false
            });
            return;
        }

        const win = window.open('', '_blank');
        if (!win) {
            if (typeof window.abrirVisorDocumentoPWA === 'function') {
                window.abrirVisorDocumentoPWA({
                    titulo: `Paquete Contable ${mesNombre} ${state.anio}`,
                    htmlContenido: docHtml,
                    nombreArchivo: `Paquete_Contable_FB_${mesNombre}_${state.anio}.pdf`,
                    esTicket58: false
                });
            }
            return;
        }
        win.document.open();
        win.document.write(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>Paquete Contable ${esc(mesNombre)} ${state.anio}</title><style>body{margin:0;padding:15px;font-family:Arial,sans-serif;}table th,table td{border:1px solid #cbd5e1;padding:4px 6px;}@media print{.no-print{display:none!important;}}</style></head><body><div class="no-print" style="text-align:center;margin-bottom:14px;"><button onclick="window.print()" style="background:#385723;color:#fff;border:none;padding:10px 22px;border-radius:6px;font-weight:bold;cursor:pointer;">🖨️ Imprimir / Guardar PDF</button></div>${docHtml}</body></html>`);
        win.document.close();
        setTimeout(() => { win.focus(); win.print(); }, 500);
    };

    // =====================================================================
    // 📅 ACCIONES DEL CALENDARIO SENIAT Y .ICS (BLOQUE 6)
    // =====================================================================
    window.irACifrasPeriodoObligacion = async function(anio, mesStr) {
        state.anio = parseInt(anio, 10) || 2027;
        state.mes = String(mesStr || '01').padStart(2, '0');
        await asegurarCalendarioAnio(state.anio);
        window.cambiarSubtabContabilidad('declarar');
        renderHeaderPerfilYControles();
        toast('info', `Mostrando cifras de ${MESES_NOMBRE[parseInt(state.mes, 10) - 1]} ${state.anio}`);
    };

    window.descargarICSRecordatorio = function(obId) {
        const list = state.obligacionesPorAnio[String(state.anio)] || [];
        const ob = list.find(x => x.id === obId);
        if (!ob) return;
        const ymd = String(ob.fechaVencimiento || '').replace(/-/g, '');
        if (ymd.length !== 8) { alert('Fecha de vencimiento inválida.'); return; }

        const dObj = parseFechaContable(ob.fechaVencimiento)?.dateObj || new Date();
        const nextD = new Date(dObj.getTime() + 86400000);
        const ymdEnd = `${nextD.getFullYear()}${String(nextD.getMonth() + 1).padStart(2, '0')}${String(nextD.getDate()).padStart(2, '0')}`;
        const stamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

        const ics = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//Inversiones FB Parts CA//Contabilidad Tributaria//ES',
            'CALSCALE:GREGORIAN',
            'BEGIN:VEVENT',
            `UID:fbparts-${ob.id}@fybparts.com`,
            `DTSTAMP:${stamp}`,
            `DTSTART;VALUE=DATE:${ymd}`,
            `DTEND;VALUE=DATE:${ymdEnd}`,
            `SUMMARY:${ob.titulo} — ${state.perfilFiscal.razonSocial}`,
            `DESCRIPTION:RIF ${state.perfilFiscal.rif} | ${ob.ventanaTexto}. ${ob.nota || ''}`,
            'BEGIN:VALARM',
            'TRIGGER:-P3D',
            'ACTION:DISPLAY',
            `DESCRIPTION:Faltan 3 días: ${ob.titulo}`,
            'END:VALARM',
            'BEGIN:VALARM',
            'TRIGGER:-P1D',
            'ACTION:DISPLAY',
            `DESCRIPTION:¡Mañana vence!: ${ob.titulo}`,
            'END:VALARM',
            'END:VEVENT',
            'END:VCALENDAR'
        ].join('\r\n');

        const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Vencimiento_${ob.id}.ics`;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 400);
        toast('success', 'Recordatorio .ics descargado (alertas 3d y 1d antes)');
    };

    window.abrirModalDeclararObligacion = function(obId) {
        const list = state.obligacionesPorAnio[String(state.anio)] || [];
        const ob = list.find(x => x.id === obId);
        if (!ob) return;
        document.getElementById('ob-decl-id').value = ob.id;
        document.getElementById('ob-decl-titulo').textContent = ob.titulo;
        document.getElementById('ob-decl-estado').value = ob.declarado ? 'declarado' : 'pendiente';
        document.getElementById('ob-decl-fecha').value = ob.fechaDeclaracion || fechaHoyISO();
        document.getElementById('ob-decl-planilla').value = ob.nroPlanilla || '';
        document.getElementById('ob-decl-nota').value = ob.nota || '';
        document.getElementById('modal-contab-declarar-ob').style.display = 'flex';
    };

    window.cerrarModalDeclararObligacion = function() {
        const m = document.getElementById('modal-contab-declarar-ob');
        if (m) m.style.display = 'none';
    };

    window.guardarEstadoObligacion = async function(e) {
        if (e) e.preventDefault();
        const obId = document.getElementById('ob-decl-id').value;
        const anioKey = String(state.anio);
        const list = state.obligacionesPorAnio[anioKey] || [];
        const ob = list.find(x => x.id === obId);
        if (!ob) return;

        const declarado = document.getElementById('ob-decl-estado').value === 'declarado';
        ob.declarado = declarado;
        ob.fechaDeclaracion = declarado ? (document.getElementById('ob-decl-fecha').value || fechaHoyISO()) : '';
        ob.nroPlanilla = declarado ? SecuritySanitizer.cleanText(document.getElementById('ob-decl-planilla').value, 60) : '';
        ob.nota = SecuritySanitizer.cleanNote(document.getElementById('ob-decl-nota').value, 250);

        try {
            await setDoc(doc(db, 'obligaciones_fiscales', anioKey), {
                anio: state.anio,
                condicionSeniat: state.perfilFiscal.condicionSeniat,
                terminalRif: state.perfilFiscal.terminalRif,
                obligaciones: list,
                actualizadoEn: new Date().toISOString()
            }, { merge: true });
            window.cerrarModalDeclararObligacion();
            renderTabCalendario();
            if (typeof window.actualizarCentroAlertas === 'function') window.actualizarCentroAlertas();
            toast('success', declarado ? 'Obligación marcada como Declarada' : 'Obligación marcada Pendiente');
        } catch (err) {
            alert('Error guardando obligación: ' + err.message);
        }
    };

    window.regenerarCalendarioAnio = async function() {
        await asegurarCalendarioAnio(state.anio, true);
        renderTabCalendario();
        if (typeof window.actualizarCentroAlertas === 'function') window.actualizarCentroAlertas();
        toast('success', `Calendario ${state.anio} actualizado`);
    };

    // =====================================================================
    // 🤖 GEMINI API REST + GOOGLE SEARCH GROUNDING + MULTIMODAL (BLOQUE 6 & 7)
    // =====================================================================
    window.configurarGeminiKeyContabilidad = async function() {
        if (typeof window.configurarApiKeyGeminiAsync === 'function') {
            const k = await window.configurarApiKeyGeminiAsync();
            if (k) toast('success', 'Gemini API Key guardada en Firestore');
        } else if (typeof window.obtenerApiKeyGemini === 'function') {
            const k = window.obtenerApiKeyGemini(true);
            if (k) toast('success', 'Gemini API Key configurada');
        } else {
            alert('Función de configuración de Gemini API Key no disponible.');
        }
    };

    async function obtenerGeminiKeySilenciosaAsync(pedirSiFalta = true) {
        if (typeof window.cargarConfigGeminiIA === 'function') {
            try { await window.cargarConfigGeminiIA(); } catch (_) {}
        }
        let key = '';
        if (typeof window.obtenerApiKeyGemini === 'function') {
            key = window.obtenerApiKeyGemini(false);
            if (!key && pedirSiFalta) {
                if (typeof window.configurarApiKeyGeminiAsync === 'function') {
                    key = await window.configurarApiKeyGeminiAsync();
                } else {
                    key = window.obtenerApiKeyGemini(true);
                }
            }
        }
        return key;
    }

    function extraerJsonTolerante(texto) {
        if (!texto) return null;
        let clean = String(texto).trim();
        clean = clean.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
        const first = clean.indexOf('{');
        const last = clean.lastIndexOf('}');
        if (first === -1 || last <= first) return null;
        const slice = clean.substring(first, last + 1);
        try {
            return JSON.parse(slice);
        } catch (_) {
            try {
                return JSON.parse(slice.replace(/,\s*}/g, '}').replace(/,\s*]/g, ']'));
            } catch (__) {
                return null;
            }
        }
    }

    function extraerTextoPuterContab(resp) {
        if (!resp) return '';
        if (typeof window.extraerTextoRespuestaPuter === 'function') {
            return window.extraerTextoRespuestaPuter(resp);
        }
        if (typeof resp === 'string') return resp;
        if (resp?.message?.content) {
            const c = resp.message.content;
            return Array.isArray(c) ? c.map(b => b?.text || (typeof b === 'string' ? b : '')).join('\n') : String(c);
        }
        if (resp?.content) {
            const c = resp.content;
            return Array.isArray(c) ? c.map(b => b?.text || (typeof b === 'string' ? b : '')).join('\n') : String(c);
        }
        if (resp?.text) return String(resp.text);
        return '';
    }

    function extraerFuentesWebPuter(resp, jsonParsed) {
        const fuentes = [];
        const vistos = new Set();
        const agregar = (uri, title = '') => {
            const u = String(uri || '').trim();
            if (!/^https?:\/\//i.test(u) || vistos.has(u)) return;
            vistos.add(u);
            fuentes.push({ uri: u, title: String(title || u).trim() });
        };

        const citasRaw = [
            ...(Array.isArray(resp?.citations) ? resp.citations : []),
            ...(Array.isArray(resp?.message?.citations) ? resp.message.citations : [])
        ];
        citasRaw.forEach(c => {
            if (typeof c === 'string') agregar(c);
            else if (c && typeof c === 'object') agregar(c.url || c.uri || c.link, c.title || c.name);
        });

        const anots = [
            ...(Array.isArray(resp?.annotations) ? resp.annotations : []),
            ...(Array.isArray(resp?.message?.annotations) ? resp.message.annotations : [])
        ];
        anots.forEach(a => {
            const uc = a?.url_citation || a;
            if (uc?.url || uc?.uri) agregar(uc.url || uc.uri, uc.title);
        });

        if (jsonParsed && typeof jsonParsed === 'object') {
            [...(jsonParsed.cambiosOficiales || []), ...(jsonParsed.enDiscusion || [])].forEach(item => {
                const match = String(item?.fuente || '').match(/https?:\/\/[^\s<>"')\]]+/i);
                if (match) agregar(match[0], item?.gaceta || item?.tema || match[0]);
            });
        }
        return fuentes;
    }

    async function ejecutarGeminiREST({ promptSistema, promptUsuario, usarGoogleSearch = false, adjuntos = [] }) {
        // 1) BÚSQUEDA WEB EN VIVO (Radar Reforma y Gaceta IA): Puter.js como motor PRINCIPAL
        if (usarGoogleSearch) {
            const erroresWeb = [];
            const promptWeb = `${promptSistema}\n\n${promptUsuario}`;

            if (typeof puter !== 'undefined' && puter.ai && typeof puter.ai.chat === 'function') {
                const intentosWebPuter = [
                    { tag: 'puter:perplexity/sonar-pro', run: () => puter.ai.chat(promptWeb, { model: 'perplexity/sonar-pro' }) },
                    { tag: 'puter:perplexity/sonar', run: () => puter.ai.chat(promptWeb, { model: 'perplexity/sonar' }) },
                    { tag: 'puter:web_search', run: () => puter.ai.chat(promptWeb, { tools: [{ type: 'web_search' }] }) }
                ];
                for (const intento of intentosWebPuter) {
                    try {
                        const respP = await intento.run();
                        const rawText = extraerTextoPuterContab(respP);
                        if (rawText && rawText.trim().length > 15) {
                            const jsonParsed = extraerJsonTolerante(rawText);
                            const fuentes = extraerFuentesWebPuter(respP, jsonParsed);
                            return {
                                rawText,
                                json: jsonParsed,
                                fuentes,
                                model: intento.tag
                            };
                        }
                        erroresWeb.push(`${intento.tag}: respuesta vacía`);
                    } catch (eP) {
                        const msgP = String(eP?.message || eP || 'no disponible').replace(/[\r\n]+/g, ' ').slice(0, 140);
                        erroresWeb.push(`${intento.tag}: ${msgP}`);
                        console.warn(`[Radar Gaceta Web] Fallo ${intento.tag}:`, msgP);
                    }
                }
            } else {
                erroresWeb.push('Puter AI no está cargado en esta sesión');
            }

            // Respaldo secundario con Gemini API + google_search SOLO si hay API Key guardada
            const apiKeyWeb = await obtenerGeminiKeySilenciosaAsync(false);
            if (apiKeyWeb && typeof window.llamarGeminiIA === 'function') {
                try {
                    const resGemWeb = await window.llamarGeminiIA({
                        apiKey: apiKeyWeb,
                        systemInstruction: promptSistema,
                        prompt: promptUsuario,
                        usarGoogleSearch: true,
                        tools: [{ google_search: {} }],
                        generationConfig: { temperature: 0.1 },
                        allowPuterFallback: false,
                        pedirSiFalta: false
                    });
                    return {
                        rawText: resGemWeb.rawText || '',
                        json: extraerJsonTolerante(resGemWeb.rawText || ''),
                        fuentes: resGemWeb.fuentes || [],
                        model: resGemWeb.model || 'gemini-google-search'
                    };
                } catch (eGemWeb) {
                    const msgG = String(eGemWeb?.userMessage || eGemWeb?.message || 'Error en Gemini Google Search').replace(/[\r\n]+/g, ' ').slice(0, 220);
                    erroresWeb.push(`Gemini Search: ${msgG}`);
                }
            } else if (!apiKeyWeb) {
                erroresWeb.push('Sin Gemini API Key configurada para respaldo secundario');
            }

            // Regla estricta anti-alucinación: JAMÁS inventar con un modelo sin conexión web
            const errOffline = new Error(
                'Ningún motor con búsqueda web en vivo respondió para consultar la Gaceta Oficial / SENIAT (no se usó un modelo sin conexión para evitar alucinaciones).\n\n'
                + '👉 Usa el botón verde "📄 Analizar Gaceta Oficial o Providencia (Subir PDF / Foto / Pegar Texto)" para analizar la gaceta o providencia directamente.\n\n'
                + 'Motores verificados: ' + erroresWeb.join(' | ')
            );
            errOffline.userMessage = errOffline.message;
            throw errOffline;
        }

        // 2) SIN BÚSQUEDA WEB (Analizar Gaceta PDF/Foto/Texto e Importar Providencia SPE):
        // Gemini API gratuito con rotación válida primero; fallback automático transparente a Puter.js si falla o falta clave
        const apiKey = await obtenerGeminiKeySilenciosaAsync(false);

        if (typeof window.llamarGeminiIA === 'function') {
            const res = await window.llamarGeminiIA({
                apiKey,
                systemInstruction: promptSistema,
                prompt: promptUsuario,
                adjuntos,
                usarGoogleSearch: false,
                generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
                allowPuterFallback: true,
                pedirSiFalta: false
            });
            return {
                rawText: res.rawText || '',
                json: extraerJsonTolerante(res.rawText || ''),
                fuentes: res.fuentes || [],
                model: res.model || 'gemini-3.6-flash'
            };
        }

        if (typeof puter !== 'undefined' && puter.ai && typeof puter.ai.chat === 'function') {
            const imgs = (adjuntos || [])
                .filter(a => a?.base64 && /^image\//i.test(String(a?.mimeType || '')))
                .map(a => `data:${a.mimeType};base64,${a.base64}`);
            const promptComb = `${promptSistema}\n\n${promptUsuario}`;
            const respP = imgs.length > 0
                ? await puter.ai.chat(promptComb, imgs.length === 1 ? imgs[0] : imgs)
                : await puter.ai.chat(promptComb);
            const rawText = extraerTextoPuterContab(respP);
            return { rawText, json: extraerJsonTolerante(rawText), fuentes: [], model: 'puter-ai' };
        }

        throw new Error('El motor centralizado window.llamarGeminiIA no está inicializado.');
    }

    // Importar Providencia SENIAT SPE Terminal 8 (Bloque 6)
    window.abrirModalImportarProvidenciaSPE = function() {
        state.speAdjuntos = [];
        state.spePreviewObligaciones = [];
        const prev = document.getElementById('spe-import-preview');
        const filesEl = document.getElementById('spe-import-files-list');
        if (prev) prev.innerHTML = '';
        if (filesEl) filesEl.innerHTML = '';
        const inp = document.getElementById('spe-import-file-input');
        if (inp) inp.value = '';
        document.getElementById('modal-contab-spe-import').style.display = 'flex';
    };

    window.cerrarModalImportarProvidenciaSPE = function() {
        const m = document.getElementById('modal-contab-spe-import');
        if (m) m.style.display = 'none';
    };

    async function leerArchivoComoBase64(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                const res = String(reader.result || '');
                const idx = res.indexOf(',');
                resolve({
                    name: file.name,
                    mimeType: file.type || 'application/octet-stream',
                    base64: idx >= 0 ? res.slice(idx + 1) : res
                });
            };
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    }

    window.alSeleccionarArchivoProvidenciaSPE = async function(inputEl) {
        const files = Array.from(inputEl?.files || []);
        state.speAdjuntos = [];
        for (const f of files.slice(0, 3)) {
            state.speAdjuntos.push(await leerArchivoComoBase64(f));
        }
        const listEl = document.getElementById('spe-import-files-list');
        if (listEl) {
            listEl.innerHTML = state.speAdjuntos.map(a => `<span style="background:#eef3f0; color:#385723; padding:3px 8px; border-radius:6px; font-size:11.5px; font-weight:700;">📎 ${esc(a.name)}</span>`).join(' ');
        }
    };

    window.analizarProvidenciaSPEConIA = async function() {
        const texto = String(document.getElementById('spe-import-texto')?.value || '').trim();
        if (state.speAdjuntos.length === 0 && !texto) {
            alert('Sube una imagen o PDF de la Providencia SENIAT o pega el texto del calendario.');
            return;
        }
        const terminal = state.perfilFiscal.terminalRif || '8';
        const btn = document.getElementById('btn-analizar-spe-ia');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Extrayendo Terminal ' + esc(terminal) + '...'; }

        try {
            const promptSys = `Eres un experto tributario venezolano. Extrae ÚNICAMENTE las fechas de vencimiento oficiales de la Providencia SENIAT adjunta para el terminal de RIF "${terminal}" (año ${state.anio}).
REGLA ANTI-ALUCINACIÓN: NO inventes ni estimes fechas que no aparezcan explícitamente para el terminal ${terminal} en el documento.
Devuelve SOLO JSON válido con este formato:
{
  "providencia": "SNAT/...",
  "fechas": [
    { "tipo": "IVA" | "RET_ISLR" | "IGTF" | "ISLR_ANUAL", "titulo": "...", "periodoMes": "01", "periodoAnio": ${state.anio}, "fechaVencimiento": "YYYY-MM-DD", "nota": "..." }
  ]
}`;
            const res = await ejecutarGeminiREST({
                promptSistema: promptSys,
                promptUsuario: texto || `Extrae todas las fechas del calendario de Sujetos Pasivos Especiales para el terminal ${terminal} en ${state.anio}.`,
                usarGoogleSearch: false,
                adjuntos: state.speAdjuntos
            });

            const fechas = Array.isArray(res.json?.fechas) ? res.json.fechas : [];
            state.spePreviewObligaciones = fechas;
            const prev = document.getElementById('spe-import-preview');
            if (prev) {
                if (fechas.length === 0) {
                    prev.innerHTML = '<div style="padding:12px; background:#fef2f2; color:#991b1b; border-radius:8px; font-size:12px;">No se encontraron fechas legibles para el terminal ' + esc(terminal) + ' en el documento.</div>';
                } else {
                    prev.innerHTML = `
                        <div style="background:#f0fdf4; border:1px solid #86efac; border-radius:8px; padding:10px; margin-top:10px;">
                            <div style="font-weight:800; color:#166534; font-size:12.5px; margin-bottom:6px;">Providencia: ${esc(res.json.providencia || 'Detectada')} • ${fechas.length} fecha(s) para Terminal ${esc(terminal)}</div>
                            <ul style="margin:0 0 10px 18px; font-size:12px;">
                                ${fechas.map(f => `<li><strong>${esc(f.fechaVencimiento)}</strong> — ${esc(f.titulo)} (${esc(f.tipo)})</li>`).join('')}
                            </ul>
                            <button type="button" onclick="window.aplicarProvidenciaSPEAlCalendario()" style="background:#16a34a; color:#fff; border:none; padding:8px 14px; border-radius:6px; font-weight:700; cursor:pointer;">✅ Guardar Fechas SPE en Calendario ${state.anio}</button>
                        </div>
                    `;
                }
            }
        } catch (err) {
            const msgErr = err?.userMessage || err?.message || 'Error analizando la Providencia SPE.';
            alert(msgErr);
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '✨ Extraer Fechas Terminal ' + esc(terminal); }
        }
    };

    window.aplicarProvidenciaSPEAlCalendario = async function() {
        const fechas = state.spePreviewObligaciones || [];
        if (fechas.length === 0) return;
        const anioKey = String(state.anio);
        const lista = state.obligacionesPorAnio[anioKey] || [];

        fechas.forEach((f, idx) => {
            const id = `${state.anio}-spe-${f.tipo || 'IVA'}-${f.periodoMes || idx}-${f.fechaVencimiento}`;
            const existing = lista.find(o => o.id === id);
            const obj = {
                id,
                tipo: f.tipo || 'IVA',
                titulo: `${f.titulo || f.tipo} (SPE Term. ${state.perfilFiscal.terminalRif})`,
                periodoMes: String(f.periodoMes || '01').padStart(2, '0'),
                periodoAnio: parseInt(f.periodoAnio || state.anio, 10),
                periodoLabel: `${MESES_NOMBRE[(parseInt(f.periodoMes || '1', 10) - 1)] || ''} ${f.periodoAnio || state.anio}`,
                ventanaTexto: `Providencia SPE Terminal ${state.perfilFiscal.terminalRif}`,
                fechaVencimiento: f.fechaVencimiento,
                declarado: existing?.declarado || false,
                fechaDeclaracion: existing?.fechaDeclaracion || '',
                nroPlanilla: existing?.nroPlanilla || '',
                nota: f.nota || 'Importado desde Providencia SENIAT SPE',
                origen: 'spe_providencia'
            };
            if (existing) Object.assign(existing, obj);
            else lista.push(obj);
        });
        lista.sort((a, b) => String(a.fechaVencimiento || '').localeCompare(String(b.fechaVencimiento || '')));
        state.obligacionesPorAnio[anioKey] = lista;
        await setDoc(doc(db, 'obligaciones_fiscales', anioKey), {
            anio: state.anio,
            condicionSeniat: state.perfilFiscal.condicionSeniat,
            terminalRif: state.perfilFiscal.terminalRif,
            obligaciones: lista,
            actualizadoEn: new Date().toISOString()
        }, { merge: true });
        window.cerrarModalImportarProvidenciaSPE();
        renderTabCalendario();
        toast('success', 'Fechas SPE aplicadas al calendario');
    };

    // Radar Reforma y Gaceta IA (Bloque 7)
    window.consultarNovedadesGacetaIA = async function() {
        const btn = document.getElementById('btn-radar-busqueda-web');
        const oldHtml = btn ? btn.innerHTML : '';
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Buscando en Gaceta Oficial y SENIAT...'; }

        try {
            const hoy = fechaHoyISO();
            const p = state.perfilFiscal || DEFAULT_PERFIL_FISCAL;
            const razonOficial = p.razonSocial || 'INVERSIONES FB PARTS, C.A.';
            const jurisdiccion = p.jurisdiccionSeniat || DEFAULT_PERFIL_FISCAL.jurisdiccionSeniat;
            const rubro = p.rubroObjeto || DEFAULT_PERFIL_FISCAL.rubroObjeto;
            const domicilio = p.domicilioFiscal || DEFAULT_PERFIL_FISCAL.domicilioFiscal;
            const muniActivo = p.aplicaImpuestoMunicipal === true;

            const paramResumen = JSON.stringify({
                alicuotaIvaGeneral: state.parametros.alicuotaIvaGeneral,
                alicuotaIvaReducida: state.parametros.alicuotaIvaReducida,
                alicuotaIgtf: state.parametros.alicuotaIgtf,
                alicuotaMunicipal: muniActivo ? state.parametros.alicuotaMunicipal : 0,
                aplicaImpuestoMunicipal: muniActivo,
                diaLimiteIvaOrdinario: state.parametros.diaLimiteIvaOrdinario,
                diaLimiteRetIslr: state.parametros.diaLimiteRetIslr,
                diaLimiteMunicipal: state.parametros.diaLimiteMunicipal,
                valorUT: state.parametros.valorUT
            });

            const promptSistema = `Eres un Auditor Tributario Senior especialista en Derecho Tributario Venezolano asesorando a "${razonOficial}" (RIF: ${p.rif || 'J-50397111-8'}, Terminal ${p.terminalRif || '8'}).
PERFIL LEGAL Y TRIBUTARIO OFICIAL:
- Condición SENIAT: ${p.condicionSeniat === 'especial' ? 'Sujeto Pasivo Especial (SPE)' : 'Contribuyente Ordinario del IVA (sujeto a retención del 75% de IVA por clientes agentes de retención SPE)'}.
- Jurisdicción SENIAT: ${jurisdiccion}.
- Domicilio Fiscal: ${domicilio}.
- Rubro / Objeto Social: ${rubro}.
- Impuesto Municipal / Patente: ${muniActivo ? 'ACTIVO (aplica declaración municipal)' : 'NO APLICA actualmente (operación a puerta cerrada sin Patente Municipal activa — priorizar tributos nacionales SENIAT e importaciones; mencionar municipal solo como referencia secundaria si hay reforma nacional relevante)'}.
Fecha de consulta: ${hoy}.
REGLA ANTI-ALUCINACIÓN OBLIGATORIA:
1. Utiliza búsqueda web real para consultar fuentes reales y vigentes de Venezuela (2025/2026/2027), priorizando normativa relevante al sector de repuestos/autopartes, importaciones/aduanas (DUA) y Contribuyentes Ordinarios del IVA con retenciones SPE del 75%.
2. Devuelve ÚNICAMENTE cambios respaldados por fuentes reales citando Número de Gaceta Oficial o Providencia Administrativa SENIAT, fecha de publicación y fuente.
3. Si un tema sigue siendo propuesta, anteproyecto o rumor sin Gaceta Oficial publicada, colócalo EXCLUSIVAMENTE en "enDiscusion" y declara explícitamente "Sin cambios confirmados en Gaceta Oficial" en "cambiosOficiales" para ese tema.
4. Compara contra nuestros parámetros actuales: ${paramResumen}. Solo incluye entradas en "cambiosParametrosNivel1" si existe una Gaceta/Providencia oficial publicada que cambie alguno de estos campos: alicuotaIvaGeneral, alicuotaIvaReducida, alicuotaIgtf, alicuotaMunicipal, diaLimiteIvaOrdinario, diaLimiteRetIslr, diaLimiteMunicipal, valorUT, tramosIslrTarifa2.
5. Responde ÚNICAMENTE con un objeto JSON válido con esta estructura exacta (sin texto fuera del JSON):
{
  "titulo": "Resumen Gaceta Oficial y SENIAT al ${hoy}",
  "resumen": "Resumen ejecutivo claro y factual",
  "cambiosOficiales": [
    { "tema": "...", "detalle": "...", "gaceta": "Gaceta Oficial N° ... / Providencia ...", "fechaPublicacion": "YYYY-MM-DD", "fuente": "..." }
  ],
  "enDiscusion": [
    { "tema": "...", "detalle": "...", "fuente": "..." }
  ],
  "cambiosParametrosNivel1": [
    { "campo": "valorUT", "etiqueta": "Valor Unidad Tributaria (Bs)", "valorActual": ${state.parametros.valorUT}, "valorNuevo": 0, "vigenteDesde": "YYYY-MM-DD", "gaceta": "..." }
  ],
  "cambiosEstructuralesNivel2": [
    { "titulo": "...", "descripcion": "...", "archivos": ["contabilidad_fiscal.js", "admin.html"], "promptTecnico": "" }
  ]
}`;

            const promptUsuario = `Busca novedades oficiales vigentes en Venezuela para "${razonOficial}" (${jurisdiccion}, sector repuestos/autopartes e importaciones, ${p.condicionSeniat === 'especial' ? 'SPE' : 'Contribuyente Ordinario del IVA con 75% retención por agentes SPE'}, Impuesto Municipal ${muniActivo ? 'activo' : 'inactivo'}) sobre:
1) Reforma Tributaria 2026/2027 y reformas al Código Orgánico Tributario, IVA, IGTF o ISLR.
2) Providencias recientes del SENIAT (facturación digital / máquinas fiscales, retenciones de IVA 75% por SPE, calificación de Sujetos Pasivos Especiales e importaciones de repuestos).
3) Valor oficial vigente de la Unidad Tributaria (UT) publicado por el SENIAT en Gaceta Oficial.
4) Cambios en alícuotas de IVA (general/reducida), IGTF, ISLR o Ley Orgánica de Coordinación y Armonización de las Potestades Tributarias de los Estados y Municipios (Impuesto Municipal).
Separa estrictamente "✅ Oficial en Gaceta" de "⚠️ En Discusión / Proyecto".`;

            const res = await ejecutarGeminiREST({
                promptSistema,
                promptUsuario,
                usarGoogleSearch: true
            });

            const parsed = res.json || {
                titulo: `Consulta Gaceta Oficial / SENIAT (${hoy})`,
                resumen: res.rawText ? res.rawText.slice(0, 1200) : 'Sin cambios confirmados en Gaceta Oficial.',
                cambiosOficiales: [],
                enDiscusion: [],
                cambiosParametrosNivel1: [],
                cambiosEstructuralesNivel2: []
            };

            const alertaDoc = {
                fecha: new Date().toLocaleDateString('es-VE'),
                timestamp: Date.now(),
                tipo: 'busqueda_web',
                titulo: SecuritySanitizer.cleanText(parsed.titulo || `Radar Gaceta (${hoy})`, 180),
                resumen: String(parsed.resumen || 'Consulta realizada con Google Search Grounding.').slice(0, 2000),
                cambiosOficiales: Array.isArray(parsed.cambiosOficiales) ? parsed.cambiosOficiales : [],
                enDiscusion: Array.isArray(parsed.enDiscusion) ? parsed.enDiscusion : [],
                cambiosParametrosNivel1: Array.isArray(parsed.cambiosParametrosNivel1) ? parsed.cambiosParametrosNivel1 : [],
                cambiosEstructuralesNivel2: Array.isArray(parsed.cambiosEstructuralesNivel2) ? parsed.cambiosEstructuralesNivel2 : [],
                fuentes: res.fuentes || [],
                estado: (Array.isArray(parsed.cambiosParametrosNivel1) && parsed.cambiosParametrosNivel1.length > 0) ||
                        (Array.isArray(parsed.cambiosEstructuralesNivel2) && parsed.cambiosEstructuralesNivel2.length > 0)
                    ? 'Pendiente de Revisión'
                    : 'Revisado',
                modelo: res.model
            };

            const docRef = await addDoc(collection(db, 'alertas_gaceta'), alertaDoc);
            const guardado = { id: docRef.id, ...alertaDoc };
            state.alertasGaceta.unshift(guardado);
            state.ultimoResultadoRadar = guardado;
            renderTabRadarGaceta();
            if (typeof window.actualizarCentroAlertas === 'function') window.actualizarCentroAlertas();
            toast('success', 'Consulta en Gaceta Oficial completada');
        } catch (err) {
            console.error('[Radar Gaceta IA]', err);
            const msgLimpio = err?.userMessage || err?.message || 'No se pudo consultar la Gaceta Oficial con IA.';
            const resBox = document.getElementById('contab-radar-resultado-activo');
            if (resBox) {
                resBox.innerHTML = `<div style="background:#fef2f2; border:1.5px solid #fca5a5; color:#991b1b; padding:12px 14px; border-radius:10px; font-size:13px; line-height:1.45;">
                    <strong>⚠️ Consulta en Gaceta Oficial / SENIAT no completada:</strong><br>${esc(msgLimpio).replace(/\n/g, '<br>')}
                </div>`;
            }
            alert(msgLimpio);
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = oldHtml; }
        }
    };

    window.abrirModalAnalizarGaceta = function() {
        state.gacetaAdjuntos = [];
        document.getElementById('gaceta-texto-input').value = '';
        document.getElementById('gaceta-file-input').value = '';
        document.getElementById('gaceta-files-list').innerHTML = '';
        document.getElementById('modal-contab-gaceta').style.display = 'flex';
    };

    window.cerrarModalAnalizarGaceta = function() {
        const m = document.getElementById('modal-contab-gaceta');
        if (m) m.style.display = 'none';
    };

    window.alSeleccionarArchivoGaceta = async function(inputEl) {
        const files = Array.from(inputEl?.files || []);
        state.gacetaAdjuntos = [];
        for (const f of files.slice(0, 3)) {
            state.gacetaAdjuntos.push(await leerArchivoComoBase64(f));
        }
        const el = document.getElementById('gaceta-files-list');
        if (el) {
            el.innerHTML = state.gacetaAdjuntos.map(a => `<span style="background:#eef3f0; color:#385723; padding:3px 8px; border-radius:6px; font-size:11.5px; font-weight:700;">📎 ${esc(a.name)}</span>`).join(' ');
        }
    };

    window.ejecutarAnalisisDocumentoGaceta = async function() {
        const texto = String(document.getElementById('gaceta-texto-input')?.value || '').trim();
        if (state.gacetaAdjuntos.length === 0 && !texto) {
            alert('Sube un PDF/foto de la Gaceta Oficial o Providencia, o pega su texto.');
            return;
        }
        const btn = document.getElementById('btn-ejecutar-gaceta-ia');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Comparando contra parámetros...'; }

        try {
            const p = state.perfilFiscal || DEFAULT_PERFIL_FISCAL;
            const razonOficial = p.razonSocial || 'INVERSIONES FB PARTS, C.A.';
            const jurisdiccion = p.jurisdiccionSeniat || DEFAULT_PERFIL_FISCAL.jurisdiccionSeniat;
            const rubro = p.rubroObjeto || DEFAULT_PERFIL_FISCAL.rubroObjeto;
            const muniActivo = p.aplicaImpuestoMunicipal === true;

            const promptSistema = `Eres un Auditor Tributario Venezolano. Analiza la Gaceta Oficial o Providencia adjunta y compárala contra la configuración actual de "${razonOficial}" (RIF: ${p.rif || 'J-50397111-8'}):
- Jurisdicción SENIAT: ${jurisdiccion}
- Condición: ${p.condicionSeniat === 'especial' ? 'Sujeto Pasivo Especial (SPE)' : 'Contribuyente Ordinario del IVA (sujeto a retención del 75% por agentes SPE)'}
- Rubro / Objeto: ${rubro}
- Impuesto Municipal / Patente: ${muniActivo ? 'ACTIVO' : 'NO APLICA actualmente (operación a puerta cerrada sin Patente Municipal activa)'}
Parámetros actuales:
${JSON.stringify(state.parametros, null, 2)}

REGLA ESTRICTA:
- Extrae únicamente disposiciones presentes en el documento/texto suministrado. Nunca inventes números de Gaceta, tasas ni fechas.
- Prioriza el impacto real en el sector repuestos/autopartes e importaciones y en Contribuyente Ordinario del IVA (75% retención SPE).
- Clasifica cambios numéricos directos en "cambiosParametrosNivel1" (campos permitidos: alicuotaIvaGeneral, alicuotaIvaReducida, alicuotaIgtf, alicuotaMunicipal, diaLimiteIvaOrdinario, diaLimiteRetIslr, diaLimiteMunicipal, valorUT, tramosIslrTarifa2).
- Clasifica nuevos tributos, nuevas columnas de Libros o nuevas fórmulas que requieran editar código en "cambiosEstructuralesNivel2" generando un prompt técnico claro para Antigravity.
Responde ÚNICAMENTE con JSON válido:
{
  "titulo": "...",
  "resumen": "...",
  "cambiosOficiales": [ { "tema": "...", "detalle": "...", "gaceta": "...", "fechaPublicacion": "...", "fuente": "Documento analizado" } ],
  "enDiscusion": [],
  "cambiosParametrosNivel1": [ { "campo": "...", "etiqueta": "...", "valorActual": 0, "valorNuevo": 0, "vigenteDesde": "YYYY-MM-DD", "gaceta": "..." } ],
  "cambiosEstructuralesNivel2": [ { "titulo": "...", "descripcion": "...", "archivos": ["contabilidad_fiscal.js", "admin.html"], "promptTecnico": "..." } ]
}`;

            const res = await ejecutarGeminiREST({
                promptSistema,
                promptUsuario: texto || `Analiza el documento oficial adjunto y detecta qué parámetros tributarios o estructuras contables cambian para ${razonOficial}.`,
                usarGoogleSearch: false,
                adjuntos: state.gacetaAdjuntos
            });

            const parsed = res.json || {
                titulo: 'Análisis Manual de Gaceta / Providencia',
                resumen: res.rawText ? res.rawText.slice(0, 1200) : 'Documento analizado.',
                cambiosOficiales: [],
                enDiscusion: [],
                cambiosParametrosNivel1: [],
                cambiosEstructuralesNivel2: []
            };

            const alertaDoc = {
                fecha: new Date().toLocaleDateString('es-VE'),
                timestamp: Date.now(),
                tipo: 'documento_manual',
                titulo: SecuritySanitizer.cleanText(parsed.titulo || 'Gaceta Oficial Analizada', 180),
                resumen: String(parsed.resumen || '').slice(0, 2000),
                cambiosOficiales: Array.isArray(parsed.cambiosOficiales) ? parsed.cambiosOficiales : [],
                enDiscusion: Array.isArray(parsed.enDiscusion) ? parsed.enDiscusion : [],
                cambiosParametrosNivel1: Array.isArray(parsed.cambiosParametrosNivel1) ? parsed.cambiosParametrosNivel1 : [],
                cambiosEstructuralesNivel2: Array.isArray(parsed.cambiosEstructuralesNivel2) ? parsed.cambiosEstructuralesNivel2 : [],
                fuentes: [{ title: 'Documento suministrado por administrador', uri: '#' }],
                estado: 'Pendiente de Revisión',
                modelo: res.model
            };

            const docRef = await addDoc(collection(db, 'alertas_gaceta'), alertaDoc);
            const guardado = { id: docRef.id, ...alertaDoc };
            state.alertasGaceta.unshift(guardado);
            state.ultimoResultadoRadar = guardado;
            window.cerrarModalAnalizarGaceta();
            renderTabRadarGaceta();
            if (typeof window.actualizarCentroAlertas === 'function') window.actualizarCentroAlertas();
            toast('success', 'Documento analizado y guardado en alertas_gaceta');
        } catch (err) {
            const msgErr = err?.userMessage || err?.message || 'Error analizando el documento con Gemini IA.';
            alert(msgErr);
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '⚖️ Analizar y Comparar con IA'; }
        }
    };

    window.verAlertaGacetaEnPanel = function(alertaId) {
        const al = state.alertasGaceta.find(a => a.id === alertaId);
        if (!al) return;
        state.ultimoResultadoRadar = al;
        renderTabRadarGaceta();
        document.getElementById('contab-radar-resultado-activo')?.scrollIntoView({ behavior: 'smooth' });
    };

    window.cambiarEstadoAlertaGaceta = async function(alertaId, nuevoEstado) {
        try {
            await updateDoc(doc(db, 'alertas_gaceta', alertaId), { estado: nuevoEstado });
            const al = state.alertasGaceta.find(a => a.id === alertaId);
            if (al) al.estado = nuevoEstado;
            if (state.ultimoResultadoRadar?.id === alertaId) state.ultimoResultadoRadar.estado = nuevoEstado;
            renderTabRadarGaceta();
            if (typeof window.actualizarCentroAlertas === 'function') window.actualizarCentroAlertas();
        } catch (err) {
            alert('Error actualizando alerta: ' + err.message);
        }
    };

    window.aplicarCambioNivel1 = async function(alertaId, idxCambio) {
        const al = (alertaId ? state.alertasGaceta.find(a => a.id === alertaId) : null) || state.ultimoResultadoRadar;
        if (!al || !Array.isArray(al.cambiosParametrosNivel1) || !al.cambiosParametrosNivel1[idxCambio]) return;
        const cambio = al.cambiosParametrosNivel1[idxCambio];

        const camposPermitidos = new Set([
            'alicuotaIvaGeneral', 'alicuotaIvaReducida', 'alicuotaIgtf', 'alicuotaMunicipal',
            'diaLimiteIvaOrdinario', 'diaLimiteRetIslr', 'diaLimiteMunicipal', 'valorUT', 'tramosIslrTarifa2'
        ]);
        if (!camposPermitidos.has(cambio.campo)) {
            alert(`Campo no reconocido para Nivel 1: ${cambio.campo}`);
            return;
        }

        const confirmar = confirm(
            `¿Confirmas aplicar este cambio oficial en configuracion/parametros_tributarios?\n\n` +
            `• Parámetro: ${cambio.etiqueta || cambio.campo}\n` +
            `• Actual: ${JSON.stringify(state.parametros[cambio.campo])}\n` +
            `• Nuevo según Gaceta: ${JSON.stringify(cambio.valorNuevo)}\n` +
            `• Vigente desde: ${cambio.vigenteDesde || fechaHoyISO()}\n\n` +
            `Las vigencias anteriores se conservarán intactas en historialVigencias para no alterar meses ya declarados.`
        );
        if (!confirmar) return;

        const vigenteDesde = cambio.vigenteDesde || fechaHoyISO();
        const actualParams = structuredCloneSafe(state.parametros);
        const nuevoValor = cambio.campo === 'tramosIslrTarifa2'
            ? cambio.valorNuevo
            : parseNum(cambio.valorNuevo);

        const historial = Array.isArray(actualParams.historialVigencias) ? [...actualParams.historialVigencias] : [];
        const baseParaVigencia = {
            alicuotaIvaGeneral: actualParams.alicuotaIvaGeneral,
            alicuotaIvaReducida: actualParams.alicuotaIvaReducida,
            alicuotaIgtf: actualParams.alicuotaIgtf,
            alicuotaMunicipal: actualParams.alicuotaMunicipal,
            diaLimiteIvaOrdinario: actualParams.diaLimiteIvaOrdinario,
            diaLimiteRetIslr: actualParams.diaLimiteRetIslr,
            diaLimiteMunicipal: actualParams.diaLimiteMunicipal,
            valorUT: actualParams.valorUT,
            tramosIslrTarifa2: actualParams.tramosIslrTarifa2
        };
        baseParaVigencia[cambio.campo] = nuevoValor;

        const snapNuevo = {
            vigenteDesde,
            gaceta: cambio.gaceta || al.titulo || 'Gaceta Oficial Aplicada',
            resumen: `${cambio.etiqueta || cambio.campo}: ${JSON.stringify(nuevoValor)}`,
            ...structuredCloneSafe(baseParaVigencia)
        };
        const idxH = historial.findIndex(h => h.vigenteDesde === vigenteDesde);
        if (idxH >= 0) historial[idxH] = { ...historial[idxH], ...snapNuevo };
        else historial.push(snapNuevo);

        // Actualizar valor activo si ya entró en vigencia (o mantener historial futuro)
        if (vigenteDesde <= fechaHoyISO() || vigenteDesde <= `${state.anio}-${state.mes}-28`) {
            actualParams[cambio.campo] = nuevoValor;
        }
        actualParams.historialVigencias = historial;

        try {
            await setDoc(doc(db, 'configuracion', 'parametros_tributarios'), actualParams, { merge: true });
            state.parametros = actualParams;
            if (al.id) {
                await updateDoc(doc(db, 'alertas_gaceta', al.id), { estado: 'Aplicado' });
                al.estado = 'Aplicado';
            }
            await asegurarCalendarioAnio(state.anio, true);
            renderTodoContabilidad();
            if (typeof window.actualizarCentroAlertas === 'function') window.actualizarCentroAlertas();
            toast('success', 'Parámetro actualizado con historial de vigencias preservado');
        } catch (err) {
            alert('Error aplicando cambio: ' + err.message);
        }
    };

    window.copiarPromptNivel2 = function(alertaId, idx, btnEl) {
        const al = (alertaId ? state.alertasGaceta.find(a => a.id === alertaId) : null) || state.ultimoResultadoRadar;
        const item = al?.cambiosEstructuralesNivel2?.[idx];
        if (!item) return;
        const txt = item.promptTecnico || construirPromptTecnicoNivel2(item, al);
        copiarTexto(txt, btnEl);
    };

    // =====================================================================
    // 🚀 PUNTO DE ENTRADA DEL MÓDULO
    // =====================================================================
    window.cargarModuloContabilidad = async function(forceReload = false) {
        if (!state.initialized) {
            const hoy = new Date();
            state.anio = hoy.getFullYear() >= 2027 ? hoy.getFullYear() : 2027;
            state.mes = hoy.getFullYear() >= 2027 ? String(hoy.getMonth() + 1).padStart(2, '0') : '01';
            state.initialized = true;
        }

        const selAnio = document.getElementById('contab-anio-select');
        const selMes = document.getElementById('contab-mes-select');
        if (selAnio) selAnio.value = String(state.anio);
        if (selMes) selMes.value = String(state.mes);

        try {
            await cargarDatosContables(forceReload);
            renderTodoContabilidad();
            window.cambiarSubtabContabilidad(state.activeSubtab || 'declarar');
        } catch (err) {
            console.error('[Contabilidad] Error cargando módulo:', err);
            toast('error', 'Error cargando Contabilidad', err?.message || '');
        }
    };

    window.filtrarTablaLibroVentasContab = function() {
        const res = calcularResumenFiscalMes(state.anio, state.mes);
        renderTabLibroVentas(res);
    };

    window.filtrarCalendarioContab = function() {
        renderTabCalendario();
    };
}
