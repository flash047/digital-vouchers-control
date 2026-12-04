/**
 * Suivi financier des bons brûlés (RAF d'un magasin, administrateurs) : chiffre d'affaires réglé en bons d'achat,
 * par jour et par hôtesse, comparaison avec la période précédente, récapitulatif PDF.
 *
 * Seuls les brûlages confirmés par ASTEN (état DONE) et en montant FCFA entrent dans le chiffre d'affaires, à la date
 * de clôture chez ASTEN. Les brûlages non confirmés sont listés à part, pour contrôle.
 */
import {
  BadRequestException, Controller, ForbiddenException, Get, Module, NotFoundException, Query, StreamableFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID, Matches } from 'class-validator';
import PDFDocument from 'pdfkit';

import { Audit, AuthUser, CurrentUser, Roles } from './common/http';
import { PrismaService } from './prisma.service';

const DAY = 86400000;
const MAX_DAYS = 366;

class PeriodQuery {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Date de début au format AAAA-MM-JJ.' }) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Date de fin au format AAAA-MM-JJ.' }) to?: string;
  /** Administrateur : un magasin (sans : tout le parc). Ignoré pour un RAF, limité à son magasin. */
  @IsOptional() @IsUUID() storeId?: string;
}

export type Period = { from: Date; to: Date; days: number };

/** Période en jours entiers (Abidjan = UTC), fin incluse. Par défaut : du 1er du mois à aujourd'hui. */
export function parsePeriod(from: string | undefined, to: string | undefined, now = new Date()): Period {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = from ? Date.parse(`${from}T00:00:00Z`) : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const end = to ? Date.parse(`${to}T00:00:00Z`) : today;
  if (Number.isNaN(start) || Number.isNaN(end)) throw new BadRequestException('Date invalide.');
  if (end < start) throw new BadRequestException('La date de fin précède la date de début.');
  const days = Math.round((end - start) / DAY) + 1;
  if (days > MAX_DAYS) throw new BadRequestException(`Période limitée à ${MAX_DAYS} jours.`);
  return { from: new Date(start), to: new Date(end), days };
}

/** Période précédente de même durée (comparaison). */
export const previousPeriod = (period: Period): Period => ({
  from: new Date(period.from.getTime() - period.days * DAY), to: new Date(period.from.getTime() - DAY), days: period.days,
});

const day = (date: Date) => date.toISOString().slice(0, 10);

export type BurnRow = {
  id: bigint; reference: string; ticketNumber: string | null; closureAt: Date | null; amount: number | null; amountType: number | null;
  userId: string; userName: string; storeId: string; storeName: string; storeCode: string;
};

const counted = (row: BurnRow) => (row.amountType ?? 0) === 0 && row.amount !== null;

/** Agrégats d'une liste de brûlages confirmés : fonction pure, testée unitairement. */
export function summarize(rows: BurnRow[], period: Period) {
  const money = rows.filter(counted);
  const amount = money.reduce((sum, row) => sum + (row.amount ?? 0), 0);
  const group = (key: (row: BurnRow) => string, label: (row: BurnRow) => string) => {
    const map = new Map<string, { id: string; name: string; count: number; amount: number }>();
    for (const row of money) {
      const entry = map.get(key(row)) ?? { id: key(row), name: label(row), count: 0, amount: 0 };
      entry.count += 1;
      entry.amount += row.amount ?? 0;
      map.set(key(row), entry);
    }
    return [...map.values()].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  };
  const byDay = new Map<string, { count: number; amount: number }>();
  for (const row of money) {
    if (!row.closureAt) continue;
    const entry = byDay.get(day(row.closureAt)) ?? { count: 0, amount: 0 };
    entry.count += 1;
    entry.amount += row.amount ?? 0;
    byDay.set(day(row.closureAt), entry);
  }
  return {
    totals: { amount, count: money.length, average: money.length ? Math.round(amount / money.length) : 0 },
    daily: Array.from({ length: period.days }, (_, i) => {
      const key = day(new Date(period.from.getTime() + i * DAY));
      return { day: key, ...(byDay.get(key) ?? { count: 0, amount: 0 }) };
    }),
    byUser: group((row) => row.userId, (row) => row.userName),
    byStore: group((row) => row.storeId, (row) => `${row.storeName} (${row.storeCode})`),
    /** Bons brûlés en pourcentage ou en points : hors chiffre d'affaires. */
    otherUnits: rows.length - money.length,
  };
}

/** Variation en % (null si la période précédente est vide). */
export const variation = (current: number, previous: number) => previous ? Math.round(((current - previous) / previous) * 1000) / 10 : null;

/* ---------- PDF ---------- */

// Les polices standard du PDF (WinAnsi) n'ont pas les espaces fines insécables produites par Intl.
const SPECIAL_SPACES = new RegExp(`[${String.fromCharCode(0x202f, 0xa0)}]`, 'g');
const pdfText = (text: string) => text.replace(SPECIAL_SPACES, ' ');
const fcfa = (amount: number) => pdfText(`${new Intl.NumberFormat('fr-FR').format(amount)} FCFA`);
const frDate = (date: Date) => pdfText(new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' }).format(date));
const frDateTime = (date: Date) => pdfText(new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date));
const frDay = (key: string) => pdfText(new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit' }).format(new Date(`${key}T00:00:00Z`)));
const spaced = (reference: string) => reference.replace(/(.{4})(?=.)/g, '$1 ');

export type Report = {
  scope: { name: string; code: string } | null;
  period: Period;
  previous: Period;
  summary: ReturnType<typeof summarize>;
  previousTotals: { amount: number; count: number };
  items: BurnRow[];
  uncertain: BurnRow[];
  generatedBy: string;
  generatedAt: Date;
};

const BRAND = '#0b4f5c';
const MUTED = '#5b6b70';

/** Récapitulatif PDF (A4) : chiffres clés, CA par jour, par hôtesse (ou magasin), détail des bons, points d'attention. */
export function renderReport(report: Report): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: 'Récapitulatif des bons brûlés', Author: 'Digital Vouchers Control' } });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom - 24;
  const { summary, period } = report;

  // En-tête
  doc.fillColor(BRAND).font('Helvetica-Bold').fontSize(18).text('Récapitulatif des bons d’achat brûlés', left, 48);
  doc.moveDown(0.2).font('Helvetica').fontSize(11).fillColor('#000')
    .text(report.scope ? `${pdfText(report.scope.name)} (code ASTEN ${report.scope.code})` : 'Tous les magasins');
  doc.fillColor(MUTED).fontSize(10)
    .text(`Période du ${frDate(period.from)} au ${frDate(period.to)} (${period.days} jour${period.days > 1 ? 's' : ''})`)
    .text(`Édité le ${frDateTime(report.generatedAt)} (heure d’Abidjan) par ${pdfText(report.generatedBy)}`);
  doc.moveDown(1);

  // Chiffres clés
  const change = variation(summary.totals.amount, report.previousTotals.amount);
  const boxes: [string, string, string][] = [
    ['Chiffre d’affaires en bons brûlés', fcfa(summary.totals.amount), change === null ? 'Période précédente : aucun' : `${change > 0 ? '+' : ''}${pdfText(change.toLocaleString('fr-FR'))} % vs période précédente`],
    ['Bons brûlés', String(summary.totals.count), `Période précédente : ${report.previousTotals.count}`],
    ['Montant moyen d’un bon', fcfa(summary.totals.average), `Période précédente : ${fcfa(report.previousTotals.count ? Math.round(report.previousTotals.amount / report.previousTotals.count) : 0)}`],
  ];
  const boxWidth = (width - 16) / 3;
  const boxTop = doc.y;
  boxes.forEach(([label, value, hint], i) => {
    const x = left + i * (boxWidth + 8);
    doc.roundedRect(x, boxTop, boxWidth, 66, 6).fillAndStroke('#eef6f7', '#c9dfe3');
    doc.fillColor(MUTED).font('Helvetica').fontSize(8.5).text(label, x + 10, boxTop + 9, { width: boxWidth - 20 });
    doc.fillColor(BRAND).font('Helvetica-Bold').fontSize(15).text(value, x + 10, boxTop + 24, { width: boxWidth - 20 });
    doc.fillColor(MUTED).font('Helvetica').fontSize(7.5).text(hint, x + 10, boxTop + 47, { width: boxWidth - 20 });
  });
  doc.y = boxTop + 80;
  doc.x = left;
  if (summary.otherUnits) {
    doc.fillColor(MUTED).fontSize(8.5).text(`${summary.otherUnits} bon(s) brûlé(s) en pourcentage ou en points ne sont pas comptés dans le chiffre d’affaires.`, left);
    doc.moveDown(0.5);
  }

  type Column = { title: string; width: number; align?: 'left' | 'right' };
  const table = (title: string, columns: Column[], rows: string[][], total?: string[]) => {
    if (doc.y + 60 > bottom()) doc.addPage();
    doc.x = left;
    doc.fillColor(BRAND).font('Helvetica-Bold').fontSize(12).text(title, left);
    doc.moveDown(0.3);
    const header = () => {
      const y = doc.y;
      doc.rect(left, y, width, 18).fill(BRAND);
      let x = left;
      doc.fillColor('#fff').font('Helvetica-Bold').fontSize(8.5);
      for (const column of columns) {
        doc.text(column.title, x + 5, y + 5, { width: column.width - 10, align: column.align ?? 'left' });
        x += column.width;
      }
      doc.y = y + 18;
    };
    const line = (cells: string[], bold = false, shade = false) => {
      if (doc.y + 16 > bottom()) {
        doc.addPage();
        header();
      }
      const y = doc.y;
      if (shade) doc.rect(left, y, width, 16).fill('#f4f7f8');
      let x = left;
      doc.fillColor('#000').font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
      cells.forEach((cell, i) => {
        doc.text(pdfText(cell), x + 5, y + 4, { width: columns[i].width - 10, align: columns[i].align ?? 'left', lineBreak: false, ellipsis: true });
        x += columns[i].width;
      });
      doc.y = y + 16;
    };
    header();
    if (!rows.length) line(['Aucun', ...columns.slice(1).map(() => '')]);
    rows.forEach((row, i) => line(row, false, i % 2 === 1));
    if (total) {
      doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(BRAND).lineWidth(1).stroke();
      line(total, true);
    }
    doc.moveDown(1);
    doc.x = left;
  };

  const third = width / 3;
  table('Chiffre d’affaires par jour', [{ title: 'Jour', width: third }, { title: 'Bons brûlés', width: third, align: 'right' }, { title: 'Montant', width: third, align: 'right' }],
    summary.daily.filter((d) => d.count).map((d) => [frDay(d.day), String(d.count), fcfa(d.amount)]),
    ['Total', String(summary.totals.count), fcfa(summary.totals.amount)]);

  const groups = report.scope ? summary.byUser : summary.byStore;
  table(report.scope ? 'Par hôtesse' : 'Par magasin', [{ title: report.scope ? 'Hôtesse' : 'Magasin', width: width * 0.4 }, { title: 'Bons brûlés', width: width * 0.2, align: 'right' },
    { title: 'Montant', width: width * 0.25, align: 'right' }, { title: 'Part', width: width * 0.15, align: 'right' }],
  groups.map((g) => [g.name, String(g.count), fcfa(g.amount), summary.totals.amount ? `${Math.round((g.amount / summary.totals.amount) * 100)} %` : '—']));

  if (report.uncertain.length) {
    table('Points d’attention : brûlages non confirmés par ASTEN (hors chiffre d’affaires)', [
      { title: 'Date', width: width * 0.2 }, { title: 'Ticket', width: width * 0.14 }, { title: 'Référence', width: width * 0.28 },
      { title: 'Hôtesse', width: width * 0.2 }, { title: 'Montant', width: width * 0.18, align: 'right' },
    ], report.uncertain.map((row) => [row.closureAt ? frDateTime(row.closureAt) : '—', row.ticketNumber ?? '—', spaced(row.reference), row.userName, row.amount === null ? '—' : fcfa(row.amount)]));
  }

  table(`Détail des bons brûlés (${report.items.length})`, [
    { title: 'Date', width: width * (report.scope ? 0.18 : 0.17) }, { title: 'Ticket', width: width * (report.scope ? 0.14 : 0.13) },
    { title: 'Référence', width: width * (report.scope ? 0.28 : 0.27) }, ...(report.scope ? [] : [{ title: 'Magasin', width: width * 0.1 }]),
    { title: 'Hôtesse', width: width * (report.scope ? 0.22 : 0.15) }, { title: 'Montant', width: width * 0.18, align: 'right' as const },
  ], report.items.map((row) => [
    row.closureAt ? frDateTime(row.closureAt) : '—', row.ticketNumber ?? '—', spaced(row.reference), ...(report.scope ? [] : [row.storeCode]), row.userName,
    row.amount === null ? '—' : (row.amountType ?? 0) === 0 ? fcfa(row.amount) : `${row.amount}${row.amountType === 1 ? ' %' : ' pts'}`,
  ]), ['Total', '', '', ...(report.scope ? [] : ['']), '', fcfa(summary.totals.amount)]);

  // Pied de page sur chaque page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const y = doc.page.height - doc.page.margins.bottom - 10;
    doc.fillColor(MUTED).font('Helvetica').fontSize(7.5)
      .text('Digital Vouchers Control — bons clôturés chez ASTEN (rLoy) au nom du magasin et confirmés par relecture.', left, y, { width: width - 60, lineBreak: false })
      .text(`Page ${i - range.start + 1} / ${range.count}`, left + width - 60, y, { width: 60, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}

/* ---------- API ---------- */

@ApiTags('Finances')
@Controller('finance')
@Roles('RAF')
export class FinanceController {
  constructor(private readonly db: PrismaService) {}

  /** Périmètre : le magasin du RAF ; pour un administrateur, le magasin demandé ou tout le parc. */
  private async scope(user: AuthUser, storeId?: string): Promise<{ id: string; name: string; code: string } | null> {
    if (user.role === 'ADMIN') {
      if (!storeId) return null;
      const store = await this.db.store.findUnique({ where: { id: storeId }, select: { id: true, name: true, code: true } });
      if (!store) throw new NotFoundException('Magasin introuvable.');
      return { ...store, code: store.code ?? '—' };
    }
    if (!user.storeId || !user.storeCode) throw new ForbiddenException('Votre compte n’est rattaché à aucun magasin.');
    if (storeId && storeId !== user.storeId) throw new ForbiddenException('Ce magasin est hors de votre périmètre.');
    return { id: user.storeId, name: user.storeName ?? '', code: user.storeCode };
  }

  private async burns(storeId: string | undefined, period: Period, status: 'DONE' | 'UNCERTAIN'): Promise<BurnRow[]> {
    const rows = await this.db.redemption.findMany({
      where: { status, storeId, closureAt: { gte: period.from, lt: new Date(period.to.getTime() + DAY) } },
      orderBy: { closureAt: 'desc' }, take: 50000,
      select: {
        id: true, reference: true, ticketNumber: true, closureAt: true, amount: true, amountType: true, userId: true, storeId: true, storeCode: true,
        user: { select: { fullName: true } }, store: { select: { name: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id, reference: row.reference, ticketNumber: row.ticketNumber, closureAt: row.closureAt, amount: row.amount, amountType: row.amountType,
      userId: row.userId, userName: row.user.fullName, storeId: row.storeId, storeName: row.store.name, storeCode: row.storeCode,
    }));
  }

  private async build(user: AuthUser, query: PeriodQuery) {
    const scope = await this.scope(user, query.storeId);
    const period = parsePeriod(query.from, query.to);
    const previous = previousPeriod(period);
    const [items, earlier, uncertain] = await Promise.all([
      this.burns(scope?.id, period, 'DONE'), this.burns(scope?.id, previous, 'DONE'), this.burns(scope?.id, period, 'UNCERTAIN'),
    ]);
    const before = summarize(earlier, previous).totals;
    return { scope, period, previous, items, uncertain, summary: summarize(items, period), previousTotals: { amount: before.amount, count: before.count } };
  }

  /** Tableau de bord financier : CA des bons brûlés sur la période, par jour, par hôtesse, détail. */
  @Get('summary')
  async summary(@Query() query: PeriodQuery, @CurrentUser() user: AuthUser) {
    const data = await this.build(user, query);
    const row = (item: BurnRow) => ({ ...item, id: item.id.toString() });
    return {
      scope: data.scope,
      period: { from: day(data.period.from), to: day(data.period.to), days: data.period.days },
      previous: { from: day(data.previous.from), to: day(data.previous.to), ...data.previousTotals },
      ...data.summary,
      variation: variation(data.summary.totals.amount, data.previousTotals.amount),
      items: data.items.slice(0, 500).map(row),
      itemsTotal: data.items.length,
      uncertain: data.uncertain.map(row),
    };
  }

  /** Récapitulatif PDF de la période (journalisé). */
  @Get('report.pdf')
  @Audit('finance.report')
  async report(@Query() query: PeriodQuery, @CurrentUser() user: AuthUser) {
    const data = await this.build(user, query);
    const pdf = await renderReport({
      scope: data.scope ? { name: data.scope.name, code: data.scope.code } : null, period: data.period, previous: data.previous,
      summary: data.summary, previousTotals: data.previousTotals, items: data.items, uncertain: data.uncertain,
      generatedBy: user.fullName, generatedAt: new Date(),
    });
    const name = `recap-bons-brules-${data.scope?.code ?? 'parc'}-${day(data.period.from)}-au-${day(data.period.to)}.pdf`;
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="${name}"`, length: pdf.length });
  }
}

@Module({ controllers: [FinanceController] })
export class FinanceModule {}
