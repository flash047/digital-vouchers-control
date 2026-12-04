/**
 * Recensement des bons chez ASTEN (tableau de bord des superviseurs) : nombre total de NP des types acceptés et
 * répartition par état, compté en direct chez ASTEN avec des requêtes « count » (page_size=1), sans copier la base.
 *
 * Par type : total, non clôturés (closed=false), désactivés (clôturés avec le magasin « LOY »), non clôturés expirés
 * (expiration_date_1 = maintenant : filtre de plage « avant », vérifié sur la recette, qui ignore expiration_date__lt),
 * non clôturés pas encore disponibles (available_date_0 = maintenant : « après »). La recette ignore tout filtre sur
 * available_date : un comptage égal à celui des non clôturés est alors tenu pour « non disponible » (notYetUnknown).
 * Utilisés = total − non clôturés − désactivés ; utilisables = non clôturés − expirés − pas encore disponibles.
 */

export type CensusCounts = { total: number; valid: number; used: number; deactivated: number; expired: number; notYetValid: number };
/** notYetUnknown : ASTEN ignore le filtre sur available_date, les bons pas encore disponibles sont comptés parmi les utilisables. */
export type Census = CensusCounts & { at: Date; notYetUnknown: boolean; byType: (CensusCounts & { npType: number; notYetUnknown: boolean })[] };

export type Counter = (filters: Record<string, string>) => Promise<number>;

const rposDate = (date: Date) => date.toISOString().slice(0, 19); // RPOS : dates sans fuseau (UTC)

/** Répartition par état, déduite des cinq comptages (fonction testée unitairement). */
export function splitCounts(raw: { total: number; open: number; deactivated: number; expiredOpen: number; notYetOpen: number }): CensusCounts {
  const used = Math.max(0, raw.total - raw.open - raw.deactivated);
  const valid = Math.max(0, raw.open - raw.expiredOpen - raw.notYetOpen);
  return { total: raw.total, valid, used, deactivated: raw.deactivated, expired: raw.expiredOpen, notYetValid: raw.notYetOpen };
}

export async function takeCensus(count: Counter, types: number[], deactivationShop: string, now = new Date()): Promise<Census> {
  const byType = await Promise.all(types.map(async (npType) => {
    const base = { np_type: String(npType), is_deleted: 'false' };
    const [total, open, deactivated, expiredOpen, notYetOpen] = await Promise.all([
      count(base),
      count({ ...base, closed: 'false' }),
      count({ ...base, closed: 'true', closure_shop: deactivationShop }),
      count({ ...base, closed: 'false', expiration_date_1: rposDate(now) }),
      count({ ...base, closed: 'false', available_date_0: rposDate(now) }),
    ]);
    // Filtre ignoré par ASTEN : il renvoie tous les non clôturés (cas réel invraisemblable dès qu'un bon est ouvert).
    const notYetUnknown = open > 0 && notYetOpen === open;
    return { npType, notYetUnknown, ...splitCounts({ total, open, deactivated, expiredOpen, notYetOpen: notYetUnknown ? 0 : notYetOpen }) };
  }));
  const sum = (key: keyof CensusCounts) => byType.reduce((total, row) => total + row[key], 0);
  return {
    at: now, byType, notYetUnknown: byType.some((row) => row.notYetUnknown),
    total: sum('total'), valid: sum('valid'), used: sum('used'), deactivated: sum('deactivated'), expired: sum('expired'), notYetValid: sum('notYetValid'),
  };
}

/**
 * Cache en mémoire du dernier recensement (ASTEN_CENSUS_SECONDS, 120 s par défaut) : le tableau de bord se rafraîchit
 * toutes les 30 s sans solliciter ASTEN à chaque fois. En cas d'échec, le dernier recensement réussi reste affiché.
 */
export class CensusCache {
  private last: Census | null = null;
  private pending: Promise<Census> | null = null;

  constructor(private readonly load: () => Promise<Census>, private readonly ttlMs: number) {}

  async get(force = false): Promise<{ census: Census | null; error: string | null }> {
    if (!force && this.last && Date.now() - this.last.at.getTime() < this.ttlMs) return { census: this.last, error: null };
    try {
      this.pending ??= this.load().finally(() => { this.pending = null; });
      this.last = await this.pending;
      return { census: this.last, error: null };
    } catch (error) {
      return { census: this.last, error: error instanceof Error ? error.message : String(error) };
    }
  }
}
