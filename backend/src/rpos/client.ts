/** Client HTTP de l'API RPOS (ASTEN Retail), ressource des paiements numérotés (api_loy/np/). */
import { AstenError, isPermanentStatus, Np } from './np';

export { choiceValue } from './np';
export type { Np } from './np';

export type AstenClientConfig = {
  baseUrl: string;
  token?: string;
  username?: string;
  password?: string;
  timeoutMs: number;
  /** Chemin de la ressource NP : « api_loy/np » (serveur fidélité, confirmé par ASTEN) ou « api/np ». */
  npPath?: string;
};

/**
 * Liste RPOS. Format constaté sur la recette : { next_page, previous_page, current_page, final_page, page_size, count, results }
 * (next_page = numéro de page). Les formats « next » (URL) et liste simple sont aussi acceptés.
 */
type Listing<T> = T[] | { count?: number; next_page?: number | string | null; next?: string | null; results: T[] };

/** Met en forme une erreur RPOS : { detail } ou { champ: [messages] }. */
export function describeError(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const record = body as Record<string, unknown>;
  if (typeof record.detail === 'string') return record.detail;
  return Object.entries(record)
    .map(([field, messages]) => `${field === 'non_field_errors' ? '' : `${field} : `}${Array.isArray(messages) ? messages.join(' ') : String(messages)}`)
    .join(' ; ');
}

export class AstenClient {
  private readonly base: URL;
  private readonly npPath: string;

  constructor(private readonly config: AstenClientConfig) {
    if (!config.token && !config.username) throw new Error('Configurez ASTEN_TOKEN ou ASTEN_USERNAME / ASTEN_PASSWORD.');
    this.base = new URL(config.baseUrl.endsWith('/') ? config.baseUrl : `${config.baseUrl}/`);
    this.npPath = (config.npPath ?? 'api_loy/np').split('/').filter(Boolean).join('/');
  }

  private authorization(): string {
    if (this.config.token) return `Token ${this.config.token}`;
    return `Basic ${Buffer.from(`${this.config.username}:${this.config.password ?? ''}`).toString('base64')}`;
  }

  /** Les URI RPOS se terminent toujours par « / » (§ 2.2). */
  private url(path: string, query?: Record<string, string>): URL {
    const url = new URL(path.replace(/^\//, '').replace(/\/?$/, '/'), this.base);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    return url;
  }

  async request<T>(method: string, target: URL, body?: unknown): Promise<{ status: number; body: T }> {
    let response: Response;
    try {
      response = await fetch(target, {
        method,
        redirect: 'follow',
        headers: {
          Accept: 'application/json',
          Authorization: this.authorization(),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === 'TimeoutError' ? 'délai dépassé' : 'connexion interrompue';
      throw new AstenError(`ASTEN injoignable (${reason}).`);
    }
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch { parsed = null; }
    }
    if (!response.ok) {
      const detail = describeError(parsed);
      const auth = response.status === 401 || response.status === 403;
      const message = auth
        ? `Authentification ASTEN refusée (HTTP ${response.status}) : vérifiez ASTEN_TOKEN.${detail ? ` ${detail}` : ''}`
        : `ASTEN a répondu HTTP ${response.status}${detail ? ` : ${detail}` : ''}.`;
      throw new AstenError(message, response.status, isPermanentStatus(response.status));
    }
    return { status: response.status, body: parsed as T };
  }

  /**
   * Lit toutes les pages d'une liste, sans suivre de lien vers un autre serveur. truncated : la limite de pages a été
   * atteinte alors qu'il restait des pages (liste incomplète).
   */
  private async listAll<T>(first: URL, maxPages = 20): Promise<T[] & { truncated?: boolean }> {
    const items: T[] = [];
    let next: URL | null = first;
    for (let page = 0; next && page < maxPages; page++) {
      const current: URL = next;
      const response: { body: Listing<T> } = await this.request<Listing<T>>('GET', current);
      const body: Listing<T> = response.body;
      if (Array.isArray(body)) return [...items, ...body];
      items.push(...(body.results ?? []));
      const nextPage: number | string | null | undefined = body.next_page;
      const pageNumber: number | null = typeof nextPage === 'number' ? nextPage
        : typeof nextPage === 'string' && /^\d+$/.test(nextPage) ? Number(nextPage) : null;
      const link: string | null | undefined = typeof nextPage === 'string' && pageNumber === null ? nextPage : body.next;
      if (pageNumber !== null) {
        next = new URL(current);
        next.searchParams.set('page', String(pageNumber));
      } else {
        next = link ? new URL(link, this.base) : null;
        // Ne jamais suivre un lien vers un autre serveur (le jeton y serait envoyé).
        if (next && next.host !== this.base.host) next = new URL(next.pathname + next.search, this.base);
      }
    }
    return Object.assign(items, { truncated: next !== null });
  }

  /**
   * Tous les NP actifs (non supprimés) portant exactement cette référence, quel que soit leur type :
   * la référence n'est pas unique côté RPOS, l'appelant filtre les types acceptés et détecte les doublons.
   */
  findByReference(reference: string): Promise<Np[]> {
    return this.listAll<Np>(this.url(this.npPath, { reference, is_deleted: 'false' }), 5);
  }

  /**
   * Nombre de NP correspondant aux filtres, lu dans le champ « count » de la première page (page_size=1) :
   * une seule requête légère, sans parcourir la liste.
   */
  async countNps(filters: Record<string, string>): Promise<number> {
    const { body } = await this.request<Listing<Np>>('GET', this.url(this.npPath, { ...filters, page_size: '1' }));
    if (!Array.isArray(body) && typeof body?.count === 'number') return body.count;
    throw new AstenError('ASTEN ne fournit pas le nombre total de NP (champ « count » absent).');
  }

  /** État d'un ensemble de NP, par référence (contrôle tournant des bons suivis). */
  npsByReference(references: string[]): Promise<Np[]> {
    if (!references.length) return Promise.resolve([]);
    return this.listAll<Np>(this.url(this.npPath, { reference__in: references.join(','), page_size: '500' }));
  }

  /**
   * NP de ce type modifiés depuis une date (filtre updated_at_0, vérifié sur la recette : updated_at change à chaque
   * clôture ou réouverture). Base de la synchronisation incrémentale.
   */
  npsUpdatedSince(since: Date, npType: number, maxPages = 200): Promise<Np[] & { truncated?: boolean }> {
    return this.listAll<Np>(this.url(this.npPath, {
      np_type: String(npType), updated_at_0: since.toISOString().slice(0, 19), page_size: '500',
    }), maxPages);
  }

  /**
   * Clôture (closure_date renseignée) ou réouverture (null) d'un NP : c'est ainsi qu'ASTEN
   * désactive un bon (magasin « LOY »), il n'existe pas d'action dédiée.
   */
  async setClosure(id: string, closure: { closure_date: string | null; closure_shop: string | null }): Promise<Np> {
    const { body } = await this.request<Np>('PATCH', this.url(`${this.npPath}/${encodeURIComponent(id)}`), closure);
    return body;
  }
}

/** Client configuré depuis l'environnement (worker et API). */
export function astenClientFromEnv(): AstenClient {
  return new AstenClient({
    baseUrl: process.env.ASTEN_URL?.trim() || 'http://asten:3001',
    token: process.env.ASTEN_TOKEN?.trim() || undefined,
    username: process.env.ASTEN_USERNAME?.trim() || undefined,
    password: process.env.ASTEN_PASSWORD,
    timeoutMs: Number(process.env.ASTEN_TIMEOUT_MS?.trim() || 5000),
    npPath: process.env.ASTEN_NP_PATH?.trim() || 'api_loy/np',
  });
}

/** Magasin de clôture utilisé par ASTEN pour une désactivation hors caisse (« LOY »). */
export const deactivationShop = () => process.env.ASTEN_DEACTIVATION_SHOP?.trim() || 'LOY';

/** Types de NP acceptés en magasin (ASTEN_NP_TYPES, « 4 » = bon d'achat par défaut ; plusieurs : « 4,2 »). */
export function acceptedNpTypes(): number[] {
  const types = (process.env.ASTEN_NP_TYPES?.trim() || '4').split(',').map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value >= 0);
  return types.length ? [...new Set(types)] : [4];
}
