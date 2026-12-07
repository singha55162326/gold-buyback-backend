"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LedgerService = void 0;
const common_1 = require("@nestjs/common");
const domain_1 = require("@kpv/domain");
const prisma_service_1 = require("../../prisma/prisma.service");
const history_range_service_1 = require("../../common/services/history-range.service");
const business_day_service_1 = require("../../common/services/business-day.service");
const stock_ledger_service_1 = require("../../common/services/stock-ledger.service");
const advance_service_1 = require("../../common/services/advance.service");
const audit_service_1 = require("../../common/services/audit.service");
const cash_service_1 = require("../cash/cash.service");
const pricing_context_service_1 = require("../pricing/pricing-context.service");
const CURRENCIES = ['LAK', 'THB', 'USD'];
/**
 * The read-side of the accounting modules: COH, Wealth, WAC and the two
 * AP/AR dashboards (TOR §3.7, §8, §9).
 *
 * Every figure here is DERIVED — nothing in this service writes. Balances are
 * recomputed from the ledgers on each request rather than cached, so a
 * dashboard can never drift from the transactions underneath it.
 */
let LedgerService = class LedgerService {
    prisma;
    businessDay;
    stockLedger;
    cash;
    advance;
    pricingContext;
    range;
    audit;
    constructor(prisma, businessDay, stockLedger, cash, advance, pricingContext, range, audit) {
        this.prisma = prisma;
        this.businessDay = businessDay;
        this.stockLedger = stockLedger;
        this.cash = cash;
        this.advance = advance;
        this.pricingContext = pricingContext;
        this.range = range;
        this.audit = audit;
    }
    /* ---------------------------------------------------------------- *
     * §3.7 — WAC ປັດຈຸບັນ
     * ---------------------------------------------------------------- */
    async wac() {
        const wac = await this.stockLedger.currentWac();
        return {
            newWeightG: wac.newPosition.weightG.toFixed(),
            newCost: wac.newPosition.cost.toFixed(),
            oldWeightG: wac.oldPosition.weightG.toFixed(),
            oldCost: wac.oldPosition.cost.toFixed(),
            totalWeightG: wac.totalWeightG.toFixed(),
            totalCost: wac.totalCost.toFixed(),
            pricePerG: wac.pricePerG.toFixed(),
            pricePerBaht: wac.pricePerBaht.toFixed(),
        };
    }
    /* ---------------------------------------------------------------- *
     * §9 — AP/AR (Cash)
     * ---------------------------------------------------------------- */
    /** Net AP and AR per currency for today, including the opening carried in. */
    /** AP/AR ເງິນສົດ ຂອງມື້ການຄ້າ. ບໍ່ສົ່ງມື້ມາ = ມື້ນີ້. */
    async cashApAr(day) {
        const target = day ?? (await this.businessDay.current());
        const targetDate = business_day_service_1.BusinessDayService.toDateOnly(target.date);
        const [openings, prevMovements, movements] = await Promise.all([
            this.prisma.cashApArOpening.findMany({ where: { businessDayId: target.id } }),
            this.prisma.cashApArLedger.groupBy({
                by: ['side', 'currency'],
                where: { businessDate: { lt: targetDate }, deletedAt: null },
                _sum: { amountIn: true, amountOut: true },
            }),
            this.prisma.cashApArLedger.groupBy({
                by: ['side', 'currency'],
                where: { businessDate: targetDate, deletedAt: null },
                _sum: { amountIn: true, amountOut: true },
            }),
        ]);
        const openingByKey = new Map(openings.map((o) => [`${o.side}:${o.currency}`, (0, domain_1.dec)(o.openingAmount.toFixed())]));
        return ['AP', 'AR'].flatMap((side) => CURRENCIES.map((currency) => {
            const prevRow = prevMovements.find((m) => m.side === side && m.currency === currency);
            const prevNet = (0, domain_1.dec)(prevRow?._sum.amountIn?.toFixed() ?? 0).minus((0, domain_1.dec)(prevRow?._sum.amountOut?.toFixed() ?? 0));
            const manualOpening = openingByKey.get(`${side}:${currency}`) ?? (0, domain_1.dec)(0);
            const opening = manualOpening.plus(prevNet);
            const row = movements.find((m) => m.side === side && m.currency === currency);
            const net = (0, domain_1.netCashApAr)(opening, (0, domain_1.dec)(row?._sum.amountIn?.toFixed() ?? 0), (0, domain_1.dec)(row?._sum.amountOut?.toFixed() ?? 0));
            return {
                side,
                currency,
                opening: net.opening.toFixed(),
                increases: net.increases.toFixed(),
                decreases: net.decreases.toFixed(),
                net: net.net.toFixed(),
            };
        }));
    }
    async cashApArHistory(query, user) {
        const range = this.range.resolve(query, user);
        const where = {
            deletedAt: null,
            businessDate: history_range_service_1.HistoryRangeService.dayWindow(range),
        };
        const [rows, total] = await this.prisma.$transaction([
            this.prisma.cashApArLedger.findMany({
                where,
                include: { partner: true, category: true },
                orderBy: [{ businessDate: 'desc' }, { sequence: 'desc' }],
                skip: range.skip,
                take: range.take,
            }),
            this.prisma.cashApArLedger.count({ where }),
        ]);
        // ຜູ້ບັນທຶກ — ລູກຄ້າຂໍໃຫ້ເຫັນທຸກ Module ທີ່ມີການລົງລາຍການ.
        return this.range.page(await this.audit.withCreatorNames(rows), total, range);
    }
    /* ---------------------------------------------------------------- *
     * §8 — AP/AR (GOLD)
     * ---------------------------------------------------------------- */
    /** ຍອດລວມ AP (GOLD) ແລະ AR (GOLD), with the baht equivalent (§8.1). */
    async goldApArSummary(asOfDate, filterSide) {
        const parsedDate = typeof asOfDate === 'string' && asOfDate.trim() !== ''
            ? new Date(`${asOfDate.trim()}T00:00:00.000Z`)
            : asOfDate instanceof Date
                ? asOfDate
                : undefined;
        const today = parsedDate
            ? business_day_service_1.BusinessDayService.toDateOnly(parsedDate)
            : business_day_service_1.BusinessDayService.toDateOnly();
        const sides = filterSide ? [filterSide] : ['AP', 'AR'];
        const [prevMovements, todayMovements] = await Promise.all([
            this.prisma.goldApArLedger.groupBy({
                by: ['side'],
                where: {
                    businessDate: { lt: today },
                    deletedAt: null,
                    ...(filterSide ? { side: filterSide } : {}),
                },
                _sum: { goldInG: true, goldOutG: true },
            }),
            this.prisma.goldApArLedger.groupBy({
                by: ['side'],
                where: {
                    businessDate: today,
                    deletedAt: null,
                    ...(filterSide ? { side: filterSide } : {}),
                },
                _sum: { goldInG: true, goldOutG: true },
            }),
        ]);
        return sides.map((side) => {
            const prevRow = prevMovements.find((m) => m.side === side);
            const start = (0, domain_1.dec)(prevRow?._sum.goldInG?.toFixed() ?? 0).minus((0, domain_1.dec)(prevRow?._sum.goldOutG?.toFixed() ?? 0));
            const row = todayMovements.find((m) => m.side === side);
            const summary = (0, domain_1.summariseGoldApAr)(start, (0, domain_1.dec)(row?._sum.goldInG?.toFixed() ?? 0), (0, domain_1.dec)(row?._sum.goldOutG?.toFixed() ?? 0));
            return {
                side,
                startG: summary.startG.toFixed(),
                netMovementG: summary.netMovementG.toFixed(),
                totalG: summary.totalG.toFixed(),
                totalBaht: summary.totalBaht.toFixed(),
            };
        });
    }
    /**
     * ຕາຕະລາງແຍກຕາມແຫຼ່ງທີ່ຮັບເຂົ້າ (§8.2).
     *
     * Lists the partners an obligation can actually rest on. A partner that is
     * only ever a destination — WITHDRAW, whose handovers clear EASY's payable
     * under the §8.4 pair — carries no balance of its own, so showing it would
     * be a permanent row of zeros next to the real counterparties.
     */
    async goldApArByPartner(asOfDate, filterSide) {
        const parsedDate = typeof asOfDate === 'string' && asOfDate.trim() !== ''
            ? new Date(`${asOfDate.trim()}T00:00:00.000Z`)
            : asOfDate instanceof Date
                ? asOfDate
                : undefined;
        const today = parsedDate
            ? business_day_service_1.BusinessDayService.toDateOnly(parsedDate)
            : business_day_service_1.BusinessDayService.toDateOnly();
        const sides = filterSide ? [filterSide] : ['AP', 'AR'];
        // Identify partners that are purely passthrough redirectors (e.g. WITHDRAW -> EASY)
        // and hold no balance of their own.
        const rules = await this.prisma.goldApArPostingRule.findMany({
            where: { isActive: true },
            select: { partnerId: true, counterpartyId: true },
        });
        const redirectedPartnerIds = new Set(rules.filter((r) => r.counterpartyId !== null).map((r) => r.partnerId));
        const counterpartyIds = new Set(rules.filter((r) => r.counterpartyId !== null).map((r) => r.counterpartyId));
        // Pure passthroughs redirect their movements and are never the recipient of a redirect
        const purePassthroughIds = [...redirectedPartnerIds].filter((id) => !counterpartyIds.has(id));
        const [partners, prevMovements, todayMovements] = await Promise.all([
            this.prisma.partnerSource.findMany({
                where: {
                    tracksGoldApAr: true,
                    deletedAt: null,
                    ...(purePassthroughIds.length > 0 ? { id: { notIn: purePassthroughIds } } : {}),
                },
                orderBy: { sortOrder: 'asc' },
            }),
            this.prisma.goldApArLedger.groupBy({
                by: ['partnerId', 'side'],
                where: {
                    businessDate: { lt: today },
                    deletedAt: null,
                    ...(filterSide ? { side: filterSide } : {}),
                },
                _sum: { goldInG: true, goldOutG: true },
            }),
            this.prisma.goldApArLedger.groupBy({
                by: ['partnerId', 'side'],
                where: {
                    businessDate: today,
                    deletedAt: null,
                    ...(filterSide ? { side: filterSide } : {}),
                },
                _sum: { goldInG: true, goldOutG: true },
            }),
        ]);
        return partners.flatMap((partner) => sides.map((side) => {
            const prevRow = prevMovements.find((m) => m.partnerId === partner.id && m.side === side);
            const todayRow = todayMovements.find((m) => m.partnerId === partner.id && m.side === side);
            const broughtForward = (0, domain_1.dec)(prevRow?._sum.goldInG?.toFixed() ?? 0).minus((0, domain_1.dec)(prevRow?._sum.goldOutG?.toFixed() ?? 0));
            const increases = (0, domain_1.dec)(todayRow?._sum.goldInG?.toFixed() ?? 0);
            const decreases = (0, domain_1.dec)(todayRow?._sum.goldOutG?.toFixed() ?? 0);
            return {
                partnerId: partner.id,
                partnerCode: partner.code,
                partnerNameLo: partner.nameLo,
                side,
                broughtForwardG: broughtForward.toFixed(),
                increasesG: increases.toFixed(),
                decreasesG: decreases.toFixed(),
                currentG: (0, domain_1.partnerBalance)(broughtForward, increases, decreases).toFixed(),
            };
        }));
    }
    async goldApArHistory(query, user) {
        const range = this.range.resolve(query, user);
        const timeWin = this.range.resolveTimeWindow(range, query);
        const partnerId = query.partnerId ?? query.partner_id;
        const q = query.search?.trim();
        const where = {
            deletedAt: null,
            ...(timeWin
                ? { createdAt: timeWin }
                : { businessDate: history_range_service_1.HistoryRangeService.dayWindow(range) }),
            ...(query.side ? { side: query.side } : {}),
            ...(partnerId ? { partnerId } : {}),
            ...(q
                ? {
                    OR: [
                        { typeLabel: { contains: q, mode: 'insensitive' } },
                        { note: { contains: q, mode: 'insensitive' } },
                        { partner: { nameLo: { contains: q, mode: 'insensitive' } } },
                    ],
                }
                : {}),
        };
        const [rows, total] = await this.prisma.$transaction([
            this.prisma.goldApArLedger.findMany({
                where,
                include: { partner: true },
                orderBy: [{ businessDate: 'desc' }, { createdAt: 'desc' }, { sequence: 'desc' }],
                skip: range.skip,
                take: range.take,
            }),
            this.prisma.goldApArLedger.count({ where }),
        ]);
        return this.range.page(await this.audit.withCreatorNames(rows), total, range);
    }
    /* ---------------------------------------------------------------- *
     * §3.7 — COH (Cash On Hand ແລະ Gold On Hand)
     * ---------------------------------------------------------------- */
    /**
     * COH Cash = Cash + BCEL + LDB + Other Bank − AP + AR, per currency.
     * COH Gold = Gold NEW(g) + Gold OLD(g) − AP + AR.
     */
    /**
     * COH ຢູ່ວັນທີໃດໜຶ່ງ (TOR §3.7). ບໍ່ສົ່ງວັນທີມາ = ມື້ນີ້.
     *
     * COH ເປັນ "ຍອດຢູ່ເວລາໜຶ່ງ" ບໍ່ແມ່ນປະຫວັດ, ສະນັ້ນ filter ຈຶ່ງເປັນວັນທີດຽວ
     * ບໍ່ແມ່ນຊ່ວງ. ເງິນສົດ / ທະນາຄານ / AP-AR ອ່ານຕາມມື້ການຄ້ານັ້ນ, ສ່ວນ ຄຳ ແລະ
     * Advance ເປັນຍອດສະສົມ ຈຶ່ງອ່ານເຖິງວັນທີນັ້ນ.
     *
     * ວັນທີທີ່ບໍ່ເຄີຍເປີດເປັນມື້ການຄ້າ ຍັງອ່ານໄດ້: ມື້ນັ້ນບໍ່ມີການເຄື່ອນໄຫວ
     * ແຕ່ຍອດເງິນສົດ/ທະນາຄານ ຍັງເປັນຍອດຍົກມາ ບໍ່ແມ່ນ 0.
     */
    async coh(asOfDate) {
        const cleanDate = typeof asOfDate === 'string' && asOfDate.trim() !== '' ? asOfDate.trim() : undefined;
        const day = cleanDate
            ? await this.prisma.businessDay.findUnique({ where: { date: new Date(`${cleanDate}T00:00:00.000Z`) } })
            : await this.businessDay.current();
        const asOf = cleanDate
            ? new Date(`${cleanDate}T00:00:00.000Z`)
            : (day?.date ?? business_day_service_1.BusinessDayService.toDateOnly());
        const [cashBalances, openWalletTotals, bankBalances, apAr, goldSummary, wacPosition, advanceNet] = await Promise.all([
            this.cash.cashBalances(asOf),
            this.cash.openShiftWalletTotals(asOf),
            this.cash.bankBalances(asOf),
            // ມື້ທີ່ບໍ່ເຄີຍເປີດ: ສົ່ງ id ທີ່ບໍ່ກົງກັບແຖວໃດ ແລ້ວໄດ້ຍອດ 0 ຜ່ານເສັ້ນທາງດຽວກັນ.
            this.cashApAr(day ?? { id: '—', date: asOf }),
            this.goldApArSummary(asOf),
            this.stockLedger.currentWac(this.prisma, asOf),
            this.advance.netByCurrency(this.prisma, asOf),
        ]);
        const cashByCurrency = new Map(cashBalances.map((b) => [
            b.currency,
            (0, domain_1.dec)(b.balance).plus(openWalletTotals[b.currency] ?? (0, domain_1.dec)(0)),
        ]));
        const bankAccounts = Array.from(new Map(bankBalances.map((b) => [
            b.bankAccountId,
            { id: b.bankAccountId, code: b.bankCode, nameLo: b.bankNameLo },
        ])).values());
        const bankByCurrency = (code, currency) => {
            const row = bankBalances.find((b) => b.bankCode === code && b.currency === currency);
            return (0, domain_1.dec)(row?.actual ?? 0);
        };
        const otherBanksByCurrency = (currency) => {
            return bankBalances
                .filter((b) => b.bankCode !== 'BCEL' && b.bankCode !== 'LDB' && b.currency === currency)
                .reduce((sum, b) => sum.plus((0, domain_1.dec)(b.actual ?? 0)), (0, domain_1.dec)(0));
        };
        const bankTotalForCurrency = (currency) => {
            return bankBalances
                .filter((b) => b.currency === currency)
                .reduce((sum, b) => sum.plus((0, domain_1.dec)(b.actual ?? 0)), (0, domain_1.dec)(0));
        };
        const banksForCurrency = (currency) => {
            return bankAccounts.map((acc) => {
                const row = bankBalances.find((b) => b.bankAccountId === acc.id && b.currency === currency);
                return {
                    bankAccountId: acc.id,
                    bankCode: acc.code,
                    bankNameLo: acc.nameLo,
                    amount: (0, domain_1.dec)(row?.actual ?? 0).toFixed(),
                };
            });
        };
        const apArFor = (side, currency) => {
            const row = apAr.find((r) => r.side === side && r.currency === currency);
            return (0, domain_1.dec)(row?.net ?? 0);
        };
        const cash = CURRENCIES.map((currency) => {
            const bcel = bankByCurrency('BCEL', currency);
            const ldb = bankByCurrency('LDB', currency);
            const other = otherBanksByCurrency(currency);
            const bankTotal = bankTotalForCurrency(currency);
            const banks = banksForCurrency(currency);
            const ap = apArFor('AP', currency);
            const ar = apArFor('AR', currency);
            const advance = advanceNet[currency] ?? (0, domain_1.dec)(0);
            const cashAmount = cashByCurrency.get(currency) ?? (0, domain_1.dec)(0);
            return {
                currency,
                cash: cashAmount.toFixed(),
                bcel: bcel.toFixed(),
                ldb: ldb.toFixed(),
                otherBank: other.toFixed(),
                bankTotal: bankTotal.toFixed(),
                banks,
                ap: ap.toFixed(),
                ar: ar.toFixed(),
                advance: advance.toFixed(),
                // TOR §3.7: COH Cash = Cash + banks − AP + AR − Advance
                coh: (0, domain_1.cashOnHand)({
                    cash: cashAmount,
                    bcel,
                    ldb,
                    otherBank: other,
                    ap,
                    ar,
                    advance,
                }).toFixed(),
            };
        });
        const goldAp = (0, domain_1.dec)(goldSummary.find((s) => s.side === 'AP')?.totalG ?? 0);
        const goldAr = (0, domain_1.dec)(goldSummary.find((s) => s.side === 'AR')?.totalG ?? 0);
        const gold = (0, domain_1.goldOnHand)({
            newG: wacPosition.newPosition.weightG,
            oldG: wacPosition.oldPosition.weightG,
            apG: goldAp,
            arG: goldAr,
        });
        return {
            cash,
            gold: {
                newG: wacPosition.newPosition.weightG.toFixed(),
                oldG: wacPosition.oldPosition.weightG.toFixed(),
                apG: goldAp.toFixed(),
                arG: goldAr.toFixed(),
                cohG: gold.weightG.toFixed(),
                cohBaht: gold.baht.toFixed(),
            },
            bankAccounts,
        };
    }
    /* ---------------------------------------------------------------- *
     * §3.7 — Wealth
     * ---------------------------------------------------------------- */
    /**
     * TOR §3.7 — Module Wealth (Wealth_Calculation_Formula_Spec):
     *
     *   1. ໃຊ້ຍອດ COH Cash (Cash + Bank − AP + AR − Advance) ທັງ 3 ສະກຸນເງິນ (LAK, THB, USD)
     *   2. ແປງເປັນ LAK ດ້ວຍອັດຕາແລກປ່ຽນ "ຂາຍ" (THB Sell × COH THB, USD Sell × COH USD)
     *   3. ທຽບເງິນລວມເປັນຄຳ: ບາດ = ລວມ LAK / ລາຄາຂາຍ 1 ບາດ (ຮູບປະພັນ), ກຣາມ = ບາດ × 15
     *   4. ບວກ/ລົບ COH Gold (ຄຳໃໝ່ + ຄຳເກົ່າ − Gold AP + Gold AR) = Wealth ສຸດທິ (g)
     */
    async wealth(asOfDate) {
        const cleanDate = typeof asOfDate === 'string' && asOfDate.trim() !== '' ? asOfDate.trim() : undefined;
        const [coh, context] = await Promise.all([
            this.coh(cleanDate),
            this.pricingContext.load(cleanDate),
        ]);
        const thbSellRate = (0, domain_1.dec)(context.rates.thbSellRate.toFixed());
        const usdSellRate = (0, domain_1.dec)(context.rates.usdSellRate.toFixed());
        const price1Baht = (0, domain_1.dec)(context.snapshot.price1Baht.toFixed());
        const rowFor = (currency) => coh.cash.find((c) => c.currency === currency);
        const lakRow = rowFor('LAK');
        const thbRow = rowFor('THB');
        const usdRow = rowFor('USD');
        const summarizeChannel = (lakRaw, thbRaw, usdRaw) => {
            const lak = (0, domain_1.dec)(lakRaw);
            const thb = (0, domain_1.dec)(thbRaw);
            const usd = (0, domain_1.dec)(usdRaw);
            const totalInLak = lak.plus(thb.mul(thbSellRate)).plus(usd.mul(usdSellRate));
            return {
                lak: lak.toFixed(),
                thb: thb.toFixed(),
                usd: usd.toFixed(),
                totalInLak: totalInLak.toFixed(),
            };
        };
        const channels = [
            {
                key: 'CASH',
                labelLo: 'ສົດ',
                ...summarizeChannel(lakRow?.cash ?? '0', thbRow?.cash ?? '0', usdRow?.cash ?? '0'),
            },
            {
                key: 'BCEL',
                labelLo: 'BCEL',
                ...summarizeChannel(lakRow?.bcel ?? '0', thbRow?.bcel ?? '0', usdRow?.bcel ?? '0'),
            },
            {
                key: 'LDB',
                labelLo: 'LDB',
                ...summarizeChannel(lakRow?.ldb ?? '0', thbRow?.ldb ?? '0', usdRow?.ldb ?? '0'),
            },
            {
                key: 'OTHER_BANK',
                labelLo: 'ທະນາຄານອື່ນ',
                ...summarizeChannel(lakRow?.otherBank ?? '0', thbRow?.otherBank ?? '0', usdRow?.otherBank ?? '0'),
            },
        ];
        const banks = coh.bankAccounts.map((acc) => {
            const pick = (row) => row?.banks.find((b) => b.bankAccountId === acc.id)?.amount ?? '0';
            return {
                bankAccountId: acc.id,
                bankCode: acc.code,
                bankNameLo: acc.nameLo,
                ...summarizeChannel(pick(lakRow), pick(thbRow), pick(usdRow)),
            };
        });
        const rawLak = (0, domain_1.dec)(lakRow?.cash ?? 0).plus((0, domain_1.dec)(lakRow?.bankTotal ?? 0));
        const rawThb = (0, domain_1.dec)(thbRow?.cash ?? 0).plus((0, domain_1.dec)(thbRow?.bankTotal ?? 0));
        const rawUsd = (0, domain_1.dec)(usdRow?.cash ?? 0).plus((0, domain_1.dec)(usdRow?.bankTotal ?? 0));
        const apLak = (0, domain_1.dec)(lakRow?.ap ?? 0);
        const apThb = (0, domain_1.dec)(thbRow?.ap ?? 0);
        const apUsd = (0, domain_1.dec)(usdRow?.ap ?? 0);
        const arLak = (0, domain_1.dec)(lakRow?.ar ?? 0);
        const arThb = (0, domain_1.dec)(thbRow?.ar ?? 0);
        const arUsd = (0, domain_1.dec)(usdRow?.ar ?? 0);
        const advanceLak = (0, domain_1.dec)(lakRow?.advance ?? 0);
        const advanceThb = (0, domain_1.dec)(thbRow?.advance ?? 0);
        const advanceUsd = (0, domain_1.dec)(usdRow?.advance ?? 0);
        const cohLak = (0, domain_1.dec)(lakRow?.coh ?? 0);
        const cohThb = (0, domain_1.dec)(thbRow?.coh ?? 0);
        const cohUsd = (0, domain_1.dec)(usdRow?.coh ?? 0);
        const newGoldG = (0, domain_1.dec)(coh.gold.newG);
        const oldGoldG = (0, domain_1.dec)(coh.gold.oldG);
        const goldApG = (0, domain_1.dec)(coh.gold.apG);
        const goldArG = (0, domain_1.dec)(coh.gold.arG);
        const cohGoldG = (0, domain_1.dec)(coh.gold.cohG);
        const wealth = (0, domain_1.calculateWealth)({
            totalLak: cohLak,
            totalThb: cohThb,
            totalUsd: cohUsd,
            thbSellRate,
            usdSellRate,
            price1Baht,
            cohGoldG,
        });
        return {
            asOf: cleanDate ?? null,
            rawLak: rawLak.toFixed(),
            rawThb: rawThb.toFixed(),
            rawUsd: rawUsd.toFixed(),
            apLak: apLak.toFixed(),
            apThb: apThb.toFixed(),
            apUsd: apUsd.toFixed(),
            arLak: arLak.toFixed(),
            arThb: arThb.toFixed(),
            arUsd: arUsd.toFixed(),
            advanceLak: advanceLak.toFixed(),
            advanceThb: advanceThb.toFixed(),
            advanceUsd: advanceUsd.toFixed(),
            totalLak: cohLak.toFixed(),
            totalThb: cohThb.toFixed(),
            totalUsd: cohUsd.toFixed(),
            cohLak: cohLak.toFixed(),
            cohThb: cohThb.toFixed(),
            cohUsd: cohUsd.toFixed(),
            thbSellRate: context.rates.thbSellRate.toFixed(),
            usdSellRate: context.rates.usdSellRate.toFixed(),
            thbBuybackRate: context.rates.thbBuybackRate.toFixed(),
            usdBuybackRate: context.rates.usdBuybackRate.toFixed(),
            thbInLak: wealth.thbInLak.toFixed(),
            usdInLak: wealth.usdInLak.toFixed(),
            price1Baht: context.snapshot.price1Baht.toFixed(),
            grandTotalLak: wealth.totalLak.toFixed(),
            cashBaht: wealth.cashBaht.toFixed(),
            cashWeightG: wealth.cashWeightG.toFixed(),
            newGoldG: newGoldG.toFixed(),
            oldGoldG: oldGoldG.toFixed(),
            goldApG: goldApG.toFixed(),
            goldArG: goldArG.toFixed(),
            stockGoldG: newGoldG.plus(oldGoldG).toFixed(),
            cohGoldG: wealth.cohGoldG.toFixed(),
            weightG: wealth.weightG.toFixed(),
            baht: wealth.baht.toFixed(),
            channels,
            banks,
        };
    }
    /**
     * Wealth ລາຍວັນ — ຍອດຄຳຕໍ່ມື້ການຄ້າ ແບ່ງໜ້າ (ຄ່າເລີ່ມຕົ້ນ 30 ມື້/ໜ້າ).
     *
     *   ຍອດຄຳຍົກມາ (g) = ຍອດຕົ້ນມື້ ຂອງ ສາງຄຳເກົ່າ + ສາງຄຳໃໝ່
     *   ຍອດຄຳສຸດທິ (g) = ຍອດທ້າຍມື້ ຂອງ ສອງສາງ
     *   ສ່ວນຕ່າງ (g)    = ຍົກມາ − ສຸດທິ
     */
    async wealthHistory(query = {}) {
        const fromDate = (query.from_date ?? query.fromDate)?.trim() || undefined;
        const toDate = (query.to_date ?? query.toDate)?.trim() || undefined;
        if (fromDate && toDate && fromDate > toDate) {
            throw new common_1.BadRequestException('ຈາກວັນທີ ຕ້ອງບໍ່ຫຼັງ ຫາວັນທີ');
        }
        const page = Math.max(1, query.page ?? 1);
        const pageSize = Math.min(200, Math.max(1, query.page_size ?? query.pageSize ?? query.limit ?? 30));
        const dateFilter = fromDate || toDate
            ? {
                ...(fromDate ? { gte: new Date(`${fromDate}T00:00:00.000Z`) } : {}),
                ...(toDate ? { lte: new Date(`${toDate}T00:00:00.000Z`) } : {}),
            }
            : undefined;
        const where = dateFilter ? { date: dateFilter } : {};
        const [days, total] = await Promise.all([
            this.prisma.businessDay.findMany({
                where,
                orderBy: { date: 'desc' },
                skip: (page - 1) * pageSize,
                take: pageSize,
                select: { id: true, date: true },
            }),
            this.prisma.businessDay.count({ where }),
        ]);
        const pageCount = Math.max(1, Math.ceil(total / pageSize));
        if (days.length === 0) {
            return {
                rows: [],
                page,
                pageSize,
                total,
                pageCount,
                fromDate: fromDate ?? null,
                toDate: toDate ?? null,
            };
        }
        const dayIds = days.map((d) => d.id);
        const [oldRows, newRows] = await Promise.all([
            this.prisma.stockOldTypeBalance.findMany({
                where: {
                    businessDayId: { in: dayIds },
                    goldType: { isStockType: true, deletedAt: null },
                },
                select: { businessDayId: true, openingWeightG: true, closingWeightG: true },
            }),
            this.prisma.stockNewSkuBalance.findMany({
                where: { businessDayId: { in: dayIds } },
                select: {
                    businessDayId: true,
                    openingQty: true,
                    totalWeightG: true,
                    goldSku: { select: { weightG: true } },
                },
            }),
        ]);
        const opening = new Map();
        const closing = new Map();
        const add = (map, key, value) => map.set(key, (map.get(key) ?? (0, domain_1.dec)(0)).plus(value));
        for (const row of oldRows) {
            add(opening, row.businessDayId, (0, domain_1.dec)(row.openingWeightG.toFixed()));
            add(closing, row.businessDayId, (0, domain_1.dec)(row.closingWeightG.toFixed()));
        }
        for (const row of newRows) {
            add(opening, row.businessDayId, (0, domain_1.dec)(row.goldSku.weightG.toFixed()).mul(row.openingQty));
            add(closing, row.businessDayId, (0, domain_1.dec)(row.totalWeightG.toFixed()));
        }
        const rows = days.map((day) => {
            const broughtForwardG = opening.get(day.id) ?? (0, domain_1.dec)(0);
            const netG = closing.get(day.id) ?? (0, domain_1.dec)(0);
            return {
                businessDayId: day.id,
                date: day.date,
                broughtForwardG: broughtForwardG.toFixed(),
                netG: netG.toFixed(),
                differenceG: broughtForwardG.minus(netG).toFixed(),
            };
        });
        return {
            rows,
            page,
            pageSize,
            total,
            pageCount,
            fromDate: fromDate ?? null,
            toDate: toDate ?? null,
        };
    }
    /* ---------------------------------------------------------------- *
     * Dashboard Executive Summary (as_of, role-scoped)
     * ---------------------------------------------------------------- */
    /**
     * ລວມຂໍ້ມູນ Dashboard ທັງໝົດໃນຄັ້ງດຽວ ຕາມວັນທີ `as_of` (ຄ່າເລີ່ມຕົ້ນ = ມື້ນີ້):
     * - Counter (Buyback, ປ່ຽນເປັນເງິນ, ສິນເຊື່ອ): ສະເພາະວັນທີທີ່ເລືອກ, ບິນທີ່ອະນຸມັດແລ້ວ
     * - Gold (Stock NEW/OLD, AP/AR GOLD): ຍອດຄົງເຫຼືອ ຢູ່ວັນທີທີ່ເລືອກ
     * - Finance (Cash, Bank, Income/Expense, AP/AR Cash, Order, Advance, ຝາກສິນຄ້າ, COH, Wealth)
     */
    async dashboardSummary(asOfDate, user) {
        const cleanDate = typeof asOfDate === 'string' && asOfDate.trim() !== '' ? asOfDate.trim() : undefined;
        const range = this.range.resolve(cleanDate ? { from_date: cleanDate, to_date: cleanDate } : {}, user);
        const dateStr = range.fromDate;
        const todayLocal = business_day_service_1.BusinessDayService.localMidnight();
        const pad = (n) => String(n).padStart(2, '0');
        const todayStr = `${todayLocal.getFullYear()}-${pad(todayLocal.getMonth() + 1)}-${pad(todayLocal.getDate())}`;
        const isToday = dateStr === todayStr;
        const dayWindow = history_range_service_1.HistoryRangeService.window(range);
        const asOfUtc = new Date(`${dateStr}T00:00:00.000Z`);
        const prevDayUtc = new Date(asOfUtc.getTime() - 86_400_000);
        const role = user?.role;
        const isFinance = role === 'ADMIN' || role === 'MANAGER' || role === 'FINANCIAL_CONTROLLER';
        const seesGold = isFinance || role === 'WAREHOUSE';
        const seesCounter = isFinance || role === 'VALUER' || role === 'PAYMENT';
        const emptyCurrencies = () => ({
            LAK: '0',
            THB: '0',
            USD: '0',
        });
        const [counter, goldAndFinance] = await Promise.all([
            seesCounter
                ? this.computeDashboardCounter(dayWindow)
                : Promise.resolve(null),
            seesGold || isFinance
                ? this.computeDashboardGoldAndFinance({
                    dateStr,
                    isToday,
                    asOfUtc,
                    prevDayUtc,
                    dayWindow,
                    until: range.until,
                    isFinance,
                    emptyCurrencies,
                })
                : Promise.resolve({ gold: null, finance: null }),
        ]);
        return {
            asOf: dateStr,
            isToday,
            counter,
            gold: seesGold ? goldAndFinance.gold : null,
            finance: isFinance ? goldAndFinance.finance : null,
        };
    }
    async computeDashboardCounter(dayWindow) {
        const [buybackAgg, exchanges, creditAgg] = await Promise.all([
            this.prisma.buyback.aggregate({
                where: {
                    deletedAt: null,
                    status: 'COMPLETED',
                    createdAt: dayWindow,
                },
                _sum: { payableAmount: true, weightG: true },
                _count: { _all: true },
            }),
            this.prisma.goldExchange.findMany({
                where: {
                    deletedAt: null,
                    status: 'COMPLETED',
                    txnType: 'EXCHANGE_TO_CASH',
                    createdAt: dayWindow,
                },
                select: {
                    totalPayable: true,
                    oldLines: { select: { weightG: true, quantity: true } },
                    newLines: { select: { weightG: true, quantity: true } },
                },
            }),
            this.prisma.goldCredit.aggregate({
                where: {
                    deletedAt: null,
                    status: { in: ['APPROVED', 'COMPLETED'] },
                    createdAt: dayWindow,
                },
                _sum: { downPayment: true, weightG: true },
                _count: { _all: true },
            }),
        ]);
        // 1. Buyback
        const bbPayable = (0, domain_1.dec)(buybackAgg._sum.payableAmount?.toFixed() ?? 0);
        const bbWeightG = (0, domain_1.dec)(buybackAgg._sum.weightG?.toFixed() ?? 0);
        const bbBaht = bbWeightG.div(domain_1.GRAMS_PER_BAHT);
        const bbPricePerBaht = bbBaht.gt(0) ? bbPayable.div(bbBaht) : (0, domain_1.dec)(0);
        // 2. ລາຍການປ່ຽນເປັນເງິນ (EXCHANGE_TO_CASH)
        let exPayable = (0, domain_1.dec)(0);
        let exOldWeightG = (0, domain_1.dec)(0);
        let exNewWeightG = (0, domain_1.dec)(0);
        for (const row of exchanges) {
            exPayable = exPayable.plus((0, domain_1.dec)(row.totalPayable.toFixed()));
            for (const l of row.oldLines) {
                exOldWeightG = exOldWeightG.plus((0, domain_1.dec)(l.weightG.toFixed()).mul(l.quantity));
            }
            for (const l of row.newLines) {
                exNewWeightG = exNewWeightG.plus((0, domain_1.dec)(l.weightG.toFixed()).mul(l.quantity));
            }
        }
        const exNetWeightG = exOldWeightG.minus(exNewWeightG);
        const exBaht = exNetWeightG.div(domain_1.GRAMS_PER_BAHT);
        const exPricePerBaht = exBaht.gt(0) ? exPayable.div(exBaht) : (0, domain_1.dec)(0);
        // 3. ລາຍການສິນເຊື່ອ (APPROVED + COMPLETED)
        const crDownPayment = (0, domain_1.dec)(creditAgg._sum.downPayment?.toFixed() ?? 0);
        const crWeightG = (0, domain_1.dec)(creditAgg._sum.weightG?.toFixed() ?? 0);
        const crBaht = crWeightG.div(domain_1.GRAMS_PER_BAHT);
        return {
            buyback: {
                totalPayableLak: bbPayable.toFixed(),
                bahtGold: bbBaht.toFixed(),
                pricePerBahtLak: bbPricePerBaht.toFixed(),
                billCount: buybackAgg._count._all,
                totalOldWeightG: bbWeightG.toFixed(),
            },
            exchange: {
                totalPayableLak: exPayable.toFixed(),
                bahtGold: exBaht.toFixed(),
                pricePerBahtLak: exPricePerBaht.toFixed(),
                billCount: exchanges.length,
                totalOldWeightG: exOldWeightG.toFixed(),
                totalNewWeightG: exNewWeightG.toFixed(),
            },
            credit: {
                totalDownPaymentLak: crDownPayment.toFixed(),
                bahtGold: crBaht.toFixed(),
                billCount: creditAgg._count._all,
                totalWeightG: crWeightG.toFixed(),
            },
        };
    }
    async computeDashboardGoldAndFinance(params) {
        const { dateStr, isToday, asOfUtc, prevDayUtc, dayWindow, until, isFinance, emptyCurrencies } = params;
        if (!isFinance) {
            // WAREHOUSE: Stock NEW/OLD + AP/AR GOLD only
            const [wacPos, goldSummary] = await Promise.all([
                this.stockLedger.currentWac(this.prisma, asOfUtc),
                this.goldApArSummary(asOfUtc),
            ]);
            const apGoldRow = goldSummary.find((s) => s.side === 'AP');
            const arGoldRow = goldSummary.find((s) => s.side === 'AR');
            const newG = wacPos.newPosition.weightG;
            const oldG = wacPos.oldPosition.weightG;
            return {
                gold: {
                    stockNewG: newG.toFixed(),
                    stockNewBaht: newG.div(domain_1.GRAMS_PER_BAHT).toFixed(),
                    stockOldG: oldG.toFixed(),
                    stockOldBaht: oldG.div(domain_1.GRAMS_PER_BAHT).toFixed(),
                    apGold: {
                        netG: apGoldRow?.totalG ?? '0',
                        baht: apGoldRow?.totalBaht ?? '0',
                    },
                    arGold: {
                        netG: arGoldRow?.totalG ?? '0',
                        baht: arGoldRow?.totalBaht ?? '0',
                    },
                },
                finance: null,
            };
        }
        const orderWhere = isToday
            ? { deletedAt: null, status: { notIn: ['COMPLETED', 'CANCELLED'] } }
            : {
                deletedAt: null,
                createdAt: { lt: until },
                status: { not: 'CANCELLED' },
                OR: [{ completedAt: null }, { completedAt: { gte: until } }],
            };
        const consignmentWhere = isToday
            ? { deletedAt: null, status: 'HELD' }
            : {
                deletedAt: null,
                createdAt: { lt: until },
                OR: [{ returnedAt: null }, { returnedAt: { gte: until } }],
            };
        const [coh, ieGrouped, orderAgg, consignmentAgg, goldSummary, dayRow, prevWacPos] = await Promise.all([
            this.coh(isToday ? undefined : dateStr),
            this.prisma.incomeExpenseTransaction.groupBy({
                by: ['kind', 'currency'],
                where: { deletedAt: null, createdAt: dayWindow },
                _sum: { amount: true },
                _count: { _all: true },
            }),
            this.prisma.order.aggregate({
                where: orderWhere,
                _sum: { weightG: true },
                _count: { _all: true },
            }),
            this.prisma.consignment.aggregate({
                where: consignmentWhere,
                _sum: { totalWeightG: true },
                _count: { _all: true },
            }),
            this.goldApArSummary(asOfUtc),
            this.prisma.businessDay.findUnique({
                where: { date: asOfUtc },
                select: { id: true },
            }),
            this.stockLedger.currentWac(this.prisma, prevDayUtc),
        ]);
        // Wealth (matching /ledger/wealth daily table: Stock OLD + Stock NEW opening vs current)
        const [oldDayRows, newDayRows] = dayRow
            ? await Promise.all([
                this.prisma.stockOldTypeBalance.findMany({
                    where: {
                        businessDayId: dayRow.id,
                        goldType: { isStockType: true, deletedAt: null },
                    },
                    select: { openingWeightG: true, closingWeightG: true },
                }),
                this.prisma.stockNewSkuBalance.findMany({
                    where: { businessDayId: dayRow.id },
                    select: {
                        openingQty: true,
                        totalWeightG: true,
                        goldSku: { select: { weightG: true } },
                    },
                }),
            ])
            : [[], []];
        const oldOpeningG = oldDayRows.length > 0
            ? oldDayRows.reduce((s, r) => s.plus((0, domain_1.dec)(r.openingWeightG.toFixed())), (0, domain_1.dec)(0))
            : prevWacPos.oldPosition.weightG;
        const oldCurrentG = oldDayRows.length > 0
            ? oldDayRows.reduce((s, r) => s.plus((0, domain_1.dec)(r.closingWeightG.toFixed())), (0, domain_1.dec)(0))
            : (0, domain_1.dec)(coh.gold.oldG);
        const newOpeningG = newDayRows.length > 0
            ? newDayRows.reduce((s, r) => s.plus((0, domain_1.dec)(r.goldSku.weightG.toFixed()).mul(r.openingQty)), (0, domain_1.dec)(0))
            : prevWacPos.newPosition.weightG;
        const newCurrentG = newDayRows.length > 0
            ? newDayRows.reduce((s, r) => s.plus((0, domain_1.dec)(r.totalWeightG.toFixed())), (0, domain_1.dec)(0))
            : (0, domain_1.dec)(coh.gold.newG);
        const wealthBroughtForwardG = oldOpeningG.plus(newOpeningG);
        const wealthCurrentG = oldCurrentG.plus(newCurrentG);
        const wealthDifferenceG = wealthBroughtForwardG.minus(wealthCurrentG);
        // Map COH per-currency buckets
        const totalCash = emptyCurrencies();
        const totalBank = emptyCurrencies();
        const totalCashAndBank = emptyCurrencies();
        const apCash = emptyCurrencies();
        const arCash = emptyCurrencies();
        const advance = emptyCurrencies();
        const cohCash = emptyCurrencies();
        for (const row of coh.cash) {
            const cashDec = (0, domain_1.dec)(row.cash);
            const bankDec = (0, domain_1.dec)(row.bankTotal);
            totalCash[row.currency] = cashDec.toFixed();
            totalBank[row.currency] = bankDec.toFixed();
            totalCashAndBank[row.currency] = cashDec.plus(bankDec).toFixed();
            apCash[row.currency] = row.ap;
            arCash[row.currency] = row.ar;
            advance[row.currency] = row.advance;
            cohCash[row.currency] = row.coh;
        }
        // Income / Expense
        const income = emptyCurrencies();
        const expense = emptyCurrencies();
        let incomeCount = 0;
        let expenseCount = 0;
        for (const row of ieGrouped) {
            const amt = (0, domain_1.dec)(row._sum.amount?.toFixed() ?? 0).toFixed();
            if (row.kind === 'INCOME') {
                income[row.currency] = amt;
                incomeCount += row._count._all;
            }
            else {
                expense[row.currency] = amt;
                expenseCount += row._count._all;
            }
        }
        const apGoldRow = goldSummary.find((s) => s.side === 'AP');
        const arGoldRow = goldSummary.find((s) => s.side === 'AR');
        const newG = (0, domain_1.dec)(coh.gold.newG);
        const oldG = (0, domain_1.dec)(coh.gold.oldG);
        return {
            gold: {
                stockNewG: newG.toFixed(),
                stockNewBaht: newG.div(domain_1.GRAMS_PER_BAHT).toFixed(),
                stockOldG: oldG.toFixed(),
                stockOldBaht: oldG.div(domain_1.GRAMS_PER_BAHT).toFixed(),
                apGold: {
                    netG: apGoldRow?.totalG ?? '0',
                    baht: apGoldRow?.totalBaht ?? '0',
                },
                arGold: {
                    netG: arGoldRow?.totalG ?? '0',
                    baht: arGoldRow?.totalBaht ?? '0',
                },
            },
            finance: {
                totalCash,
                totalBank,
                bankCount: coh.bankAccounts.length,
                totalCashAndBank,
                income,
                expense,
                incomeCount,
                expenseCount,
                apCash,
                arCash,
                orders: {
                    totalWeightG: (0, domain_1.dec)(orderAgg._sum.weightG?.toFixed() ?? 0).toFixed(),
                    billCount: orderAgg._count._all,
                },
                advance,
                consignments: {
                    totalWeightG: (0, domain_1.dec)(consignmentAgg._sum.totalWeightG?.toFixed() ?? 0).toFixed(),
                    billCount: consignmentAgg._count._all,
                },
                cohCash,
                cohGold: {
                    weightG: coh.gold.cohG,
                    baht: coh.gold.cohBaht,
                },
                wealth: {
                    broughtForwardG: wealthBroughtForwardG.toFixed(),
                    currentG: wealthCurrentG.toFixed(),
                    differenceG: wealthDifferenceG.toFixed(),
                },
            },
        };
    }
};
exports.LedgerService = LedgerService;
exports.LedgerService = LedgerService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService,
        business_day_service_1.BusinessDayService,
        stock_ledger_service_1.StockLedgerService,
        cash_service_1.CashService,
        advance_service_1.AdvanceService,
        pricing_context_service_1.PricingContextService,
        history_range_service_1.HistoryRangeService,
        audit_service_1.AuditService])
], LedgerService);
//# sourceMappingURL=ledger.service.js.map