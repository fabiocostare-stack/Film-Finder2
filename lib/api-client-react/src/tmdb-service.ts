import type {
  DirectorDiscoveriesResponse,
  DirectorProfile,
  DirectorRecommendation,
  HealthStatus,
  Movie,
  MovieAvailabilityResponse,
  MovieCreditsBatchResponse,
  MovieCreditsResponse,
  MovieErrorResponse,
  MovieProvider,
  MovieProviderListResponse,
  MovieSearchResponse,
} from "./generated/api.schemas";

const TMDB_BASE_URL = "https://api.themoviedb.org/3";
const cache = new Map<string, { expiresAt: number; value: unknown }>();

let inMemoryTmdbKey: string | null = null;
let inMemoryProxyUrl: string | null = null;

function normalizeBaseUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim().replace(/\/+$/, "");
  return trimmed || null;
}

export function setTmdbProxyUrl(url: string | null): void {
  inMemoryProxyUrl = normalizeBaseUrl(url);
}

export function getTmdbProxyUrl(): string | null {
  if (inMemoryProxyUrl) return inMemoryProxyUrl;
  const globalObj = globalThis as unknown as {
    process?: { env?: Record<string, string | undefined> };
  };
  return normalizeBaseUrl(globalObj.process?.env?.EXPO_PUBLIC_TMDB_PROXY_URL);
}

export function isTmdbConfigured(): boolean {
  return Boolean(getTmdbProxyUrl() || getTmdbApiKey());
}

export function setTmdbApiKey(key: string | null): void {
  inMemoryTmdbKey = key ? key.trim() : null;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      if (key && key.trim()) {
        window.localStorage.setItem("TMDB_API_KEY", key.trim());
      } else {
        window.localStorage.removeItem("TMDB_API_KEY");
      }
    }
  } catch {
    // Ignore storage errors in restricted iframe environments
  }
}

export function getTmdbApiKey(): string | null {
  if (inMemoryTmdbKey) return inMemoryTmdbKey;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const stored = window.localStorage.getItem("TMDB_API_KEY");
      if (stored && stored.trim()) return stored.trim();
    }
  } catch {
    // Ignore storage errors
  }
  const globalObj = globalThis as unknown as {
    process?: { env?: Record<string, string | undefined> };
  };
  if (globalObj.process?.env?.EXPO_PUBLIC_TMDB_API_KEY) {
    return globalObj.process.env.EXPO_PUBLIC_TMDB_API_KEY.trim();
  }
  return null;
}

export class ClientMovieError extends Error {
  readonly status: number;
  readonly code: string;
  readonly data: MovieErrorResponse;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.data = { error: message, code };
  }
}

type TmdbMovie = {
  id: number;
  title?: string;
  original_title?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  release_date?: string;
  vote_average?: number;
  vote_count?: number;
  genre_ids?: number[];
  original_language?: string;
};

type TmdbProvider = {
  provider_id: number;
  provider_name: string;
  logo_path: string | null;
  display_priority?: number;
};

type TmdbCreditPerson = {
  id: number;
  name?: string;
  profile_path?: string | null;
  order?: number;
  job?: string;
};

type TmdbCredits = {
  cast?: TmdbCreditPerson[];
  crew?: TmdbCreditPerson[];
};

type TmdbMovieDetails = TmdbMovie & {
  runtime?: number | null;
  credits?: TmdbCredits;
};

type TmdbPersonDetails = {
  name?: string;
  profile_path?: string | null;
  biography?: string | null;
  birthday?: string | null;
  deathday?: string | null;
  place_of_birth?: string | null;
};

type TmdbPersonMovieCredits = {
  crew?: Array<TmdbMovie & { job?: string }>;
};

type TmdbList<T> = {
  results?: T[];
  page?: number;
  total_pages?: number;
  total_results?: number;
};

type TmdbAvailability = {
  id?: number;
  results?: Record<
    string,
    {
      link?: string;
      flatrate?: TmdbProvider[];
      free?: TmdbProvider[];
      ads?: TmdbProvider[];
      rent?: TmdbProvider[];
      buy?: TmdbProvider[];
    }
  >;
};

function mapMovie(movie: TmdbMovie): Movie {
  return {
    id: movie.id,
    title: movie.title ?? movie.original_title ?? "",
    originalTitle: movie.original_title ?? movie.title ?? "",
    overview: movie.overview ?? "",
    posterPath: movie.poster_path ?? null,
    backdropPath: movie.backdrop_path ?? null,
    releaseDate: movie.release_date ?? "",
    voteAverage: movie.vote_average ?? 0,
    genreIds: movie.genre_ids ?? [],
    originalLanguage: movie.original_language ?? "",
  };
}

const PROVIDER_ALIASES: Record<number, number[]> = {
  119: [2100, 9], // Amazon Prime Video <-> Amazon Prime Video with Ads
  2100: [119, 9],
  9: [119, 2100],
};

function expandProviderIds(ids: number[]): number[] {
  const expanded = new Set<number>();
  for (const id of ids) {
    expanded.add(id);
    for (const alias of PROVIDER_ALIASES[id] ?? []) {
      expanded.add(alias);
    }
  }
  return [...expanded];
}

function mapProvider(provider: TmdbProvider): MovieProvider {
  return {
    id: provider.provider_id,
    name: provider.provider_name,
    logoPath: provider.logo_path ?? null,
    displayPriority: provider.display_priority ?? 999,
  };
}

function parseIds(value?: string | number[] | null): number[] {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return [
    ...new Set(value.split(",").map((part) => Number(part.trim()))),
  ].filter((id) => Number.isInteger(id) && id > 0);
}

function rotateItems<T>(items: readonly T[], offset: number): T[] {
  if (items.length === 0) return [];
  const start = offset % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const result = [...items];
  const rand = seededRandom(seed);
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function interleaveUnique(
  primary: readonly number[],
  secondary: readonly number[],
): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  const maxLen = Math.max(primary.length, secondary.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i < primary.length) {
      const id = primary[i];
      if (!seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    }
    if (i < secondary.length) {
      const id = secondary[i];
      if (!seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    }
  }
  return result;
}

function pickRotatedSlice<T>(
  items: readonly T[],
  count: number,
  rotation: number,
  salt: number,
): T[] {
  if (items.length <= count) return [...items];
  const seed = Math.imul(rotation + 1, 2654435761) + salt;
  return seededShuffle(items, seed).slice(0, count);
}

function bayesianRating(voteAverage: number, voteCount: number): number {
  const v = Math.max(0, voteCount);
  const m = 250;
  const C = 7.0;
  return (v / (v + m)) * voteAverage + (m / (v + m)) * C;
}

function normalizedQuality(voteAverage: number, voteCount: number): number {
  return Math.max(0, Math.min(1, (bayesianRating(voteAverage, voteCount) - 6.5) / 2.2));
}

function itemJitter(id: number, rotation: number, maxJitter: number): number {
  const seed = Math.imul(id, 73856093) ^ Math.imul(rotation + 1, 19349663);
  return seededRandom(seed)() * maxJitter;
}

function prioritizeFresh<T>(
  items: readonly T[],
  getId: (item: T) => number,
  recent: Set<number>,
  seed: number,
): T[] {
  const fresh: T[] = [];
  const stale: T[] = [];
  for (const item of items) {
    if (recent.has(getId(item))) stale.push(item);
    else fresh.push(item);
  }
  return [
    ...seededShuffle(fresh, seed),
    ...seededShuffle(stale, seed + 997),
  ];
}

const genreTerms: Record<number, string[]> = {
  12: ["avventura", "avventuroso", "adventure"],
  14: ["fantasy", "magia", "magico", "fantastico", "fantastici"],
  16: ["animazione", "animato", "cartoon", "anime"],
  18: ["dramma", "drammatico", "drammatici", "emozionante"],
  27: ["horror", "paura", "spaventoso", "terrificante"],
  28: ["azione", "action", "adrenalina", "spionaggio", "supereroi"],
  35: ["commedia", "comico", "comicità", "divertente", "risate"],
  36: ["storico", "storica", "storia", "history"],
  37: ["western", "cowboy"],
  53: ["thriller", "suspense", "tensione", "colpo di scena"],
  80: ["crime", "criminale", "mafia", "poliziesco", "gangster"],
  99: ["documentario", "documentary", "realtà"],
  878: ["fantascienza", "sci-fi", "scifi", "futuro", "spaziale"],
  9648: ["giallo", "mistero", "misterioso", "indagine", "investigativo"],
  10402: ["musicale", "musical", "musica", "concerti"],
  10749: ["romantico", "romantica", "romantici", "romance", "amore"],
  10751: ["famiglia", "family", "per tutta la famiglia"],
  10752: ["guerra", "bellico", "war"],
};

export function inferGenres(taste?: string): number[] {
  if (!taste) return [];
  const normalized = taste.toLocaleLowerCase("it-IT");
  return Object.entries(genreTerms)
    .filter(([, terms]) => terms.some((term) => normalized.includes(term)))
    .map(([id]) => Number(id));
}

type SimilarMovie = {
  movie: TmdbMovie;
  matchedSeeds: number;
  rankScore: number;
};

type WatchedPeople = {
  actorIds: number[];
  directorIds: number[];
};

type PersonDiscoverCandidate = {
  movie: TmdbMovie;
  matchedActors: boolean;
  matchedDirectors: boolean;
};

type DirectorCandidate = {
  id: number;
  source: DirectorRecommendation["source"];
  profile?: DirectorProfile;
};

async function getTmdb<T>(
  path: string,
  params: Record<string, string | number>,
  cacheMs = 5 * 60 * 1000,
): Promise<T> {
  const apiKey = getTmdbApiKey();
  const proxyUrl = getTmdbProxyUrl();
  if (!apiKey && !proxyUrl) {
    throw new ClientMovieError(
      503,
      "movie_service_not_configured",
      "Il catalogo film non è ancora configurato. Inserisci la tua chiave API TMDB nelle impostazioni del profilo.",
    );
  }

  const sortedParams = Object.entries(params).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const cacheKey = `${path}?${JSON.stringify(sortedParams)}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value as T;

  const url =
    proxyUrl && !apiKey
      ? new URL(`${proxyUrl}${path}`)
      : new URL(`${TMDB_BASE_URL}${path}`);
  if (apiKey) {
    url.searchParams.set("api_key", apiKey);
  }
  for (const [key, value] of sortedParams) {
    url.searchParams.set(key, String(value));
  }

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new ClientMovieError(
      502,
      "movie_catalog_unreachable",
      "Il catalogo TMDB non risponde. Verifica la connessione e riprova tra poco.",
    );
  }

  if (!response.ok) {
    if (response.status === 429) {
      throw new ClientMovieError(
        503,
        "movie_catalog_rate_limited",
        "TMDB sta limitando temporaneamente le richieste. Attendi qualche secondo e riprova.",
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new ClientMovieError(
        503,
        "movie_service_credentials_invalid",
        "La chiave TMDB inserita non è valida. Controlla la chiave nelle impostazioni del profilo.",
      );
    }
    throw new ClientMovieError(
      response.status === 404 ? 404 : 502,
      "movie_catalog_request_failed",
      "Non è stato possibile recuperare i dati del film da TMDB.",
    );
  }

  const value = (await response.json()) as T;
  cache.set(cacheKey, { expiresAt: Date.now() + cacheMs, value });
  if (cache.size > 1000) {
    const now = Date.now();
    for (const [key, entry] of cache) {
      if (entry.expiresAt <= now || cache.size > 800) cache.delete(key);
    }
  }
  return value;
}

function parseListResponse(
  payload: TmdbList<TmdbMovie>,
  excludeIds: number[] = [],
): MovieSearchResponse {
  const excluded = new Set(excludeIds);
  return {
    results: (payload.results ?? [])
      .map(mapMovie)
      .filter((movie) => !excluded.has(movie.id)),
    page: payload.page ?? 1,
    totalPages: payload.total_pages ?? 0,
    totalResults: payload.total_results ?? 0,
  };
}

async function getSimilarMovies(
  seedMovieIds: number[],
  page: number,
): Promise<SimilarMovie[]> {
  const candidates = new Map<number, SimilarMovie>();
  const responses = await Promise.allSettled(
    seedMovieIds
      .slice(0, 6)
      .map((movieId) =>
        getTmdb<TmdbList<TmdbMovie>>(
          `/movie/${movieId}/recommendations`,
          { language: "it-IT", page },
          12 * 60 * 60 * 1000,
        ),
      ),
  );

  for (const response of responses) {
    if (response.status !== "fulfilled") continue;
    for (const [index, movie] of (response.value.results ?? [])
      .slice(0, 20)
      .entries()) {
      const current = candidates.get(movie.id) ?? {
        movie,
        matchedSeeds: 0,
        rankScore: 0,
      };
      current.matchedSeeds += 1;
      current.rankScore += 1 / Math.log2(index + 2);
      candidates.set(movie.id, current);
    }
  }

  return [...candidates.values()].sort(
    (a, b) =>
      b.matchedSeeds - a.matchedSeeds ||
      bayesianRating(b.movie.vote_average ?? 0, b.movie.vote_count ?? 0) -
        bayesianRating(a.movie.vote_average ?? 0, a.movie.vote_count ?? 0) ||
      b.rankScore - a.rankScore,
  );
}

async function getWatchedPeople(
  seedMovieIds: number[],
  options: {
    maxSeedMovies?: number;
    maxActors?: number;
    maxDirectors?: number;
  } = {},
): Promise<WatchedPeople> {
  const { maxSeedMovies = 4, maxActors = 5, maxDirectors = 3 } = options;
  const actorWeights = new Map<number, number>();
  const directorWeights = new Map<number, number>();
  const limitedSeeds = seedMovieIds.slice(0, maxSeedMovies);

  for (let offset = 0; offset < limitedSeeds.length; offset += 6) {
    const batch = limitedSeeds.slice(offset, offset + 6);
    const responses = await Promise.allSettled(
      batch.map((movieId) =>
        getTmdb<TmdbCredits>(
          `/movie/${movieId}/credits`,
          { language: "it-IT" },
          12 * 60 * 60 * 1000,
        ),
      ),
    );

    responses.forEach((response, batchIndex) => {
      if (response.status !== "fulfilled") return;
      const seedIndex = offset + batchIndex;
      const recencyWeight = 1 / (1 + seedIndex * 0.12);
      const credits = response.value;

      (credits.cast ?? []).slice(0, 8).forEach((person, rank) => {
        const castOrder = person.order ?? rank;
        const weight = recencyWeight / (1 + castOrder * 0.12);
        actorWeights.set(person.id, (actorWeights.get(person.id) ?? 0) + weight);
      });

      (credits.crew ?? [])
        .filter((person) => person.job === "Director")
        .slice(0, 2)
        .forEach((person, rank) => {
          const weight = recencyWeight * (1.5 / (1 + rank * 0.2));
          directorWeights.set(
            person.id,
            (directorWeights.get(person.id) ?? 0) + weight,
          );
        });
    });
  }

  const topPeople = (weights: Map<number, number>, limit: number) =>
    [...weights.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, limit)
      .map(([personId]) => personId);

  return {
    actorIds: topPeople(actorWeights, maxActors),
    directorIds: topPeople(directorWeights, maxDirectors),
  };
}

async function getPersonDiscoverAtQuality(
  people: WatchedPeople,
  params: Record<string, string | number>,
  page: number,
  minRating: number,
  minVoteCount: number,
): Promise<PersonDiscoverCandidate[]> {
  const requestFor = (
    ids: number[],
    filter: "with_cast" | "with_crew",
  ): Promise<TmdbList<TmdbMovie>> =>
    ids.length === 0
      ? Promise.resolve({ results: [] })
      : getTmdb<TmdbList<TmdbMovie>>(
          "/discover/movie",
          {
            ...params,
            [filter]: ids.join("|"),
            "vote_average.gte": minRating,
            "vote_count.gte": minVoteCount,
            page,
          },
          3 * 60 * 1000,
        );

  const [castResults, crewResults] = await Promise.all([
    requestFor(people.actorIds, "with_cast"),
    requestFor(people.directorIds, "with_crew"),
  ]);
  const candidates = new Map<number, PersonDiscoverCandidate>();

  for (const movie of castResults.results ?? []) {
    candidates.set(movie.id, {
      movie,
      matchedActors: true,
      matchedDirectors: false,
    });
  }
  for (const movie of crewResults.results ?? []) {
    const candidate = candidates.get(movie.id);
    if (candidate) {
      candidate.matchedDirectors = true;
    } else {
      candidates.set(movie.id, {
        movie,
        matchedActors: false,
        matchedDirectors: true,
      });
    }
  }

  return [...candidates.values()];
}

async function getPersonDiscoverCandidates(
  people: WatchedPeople,
  params: Record<string, string | number>,
  page: number,
): Promise<PersonDiscoverCandidate[]> {
  if (people.actorIds.length === 0 && people.directorIds.length === 0) {
    return [];
  }

  const candidates = new Map<number, PersonDiscoverCandidate>();
  const merge = (list: PersonDiscoverCandidate[]) => {
    for (const candidate of list) {
      const existing = candidates.get(candidate.movie.id);
      if (existing) {
        existing.matchedActors ||= candidate.matchedActors;
        existing.matchedDirectors ||= candidate.matchedDirectors;
      } else {
        candidates.set(candidate.movie.id, candidate);
      }
    }
  };

  const preferred = await getPersonDiscoverAtQuality(
    people,
    params,
    page,
    7.2,
    200,
  );
  merge(preferred);

  if (page > 1 && preferred.length < 8) {
    const pageOnePreferred = await getPersonDiscoverAtQuality(
      people,
      params,
      1,
      7.2,
      200,
    );
    merge(pageOnePreferred);
  }

  if (candidates.size < 18) {
    const relaxed = await getPersonDiscoverAtQuality(
      people,
      params,
      1,
      6.8,
      80,
    );
    merge(relaxed);
  }

  if (candidates.size < 10) {
    const broad = await getPersonDiscoverAtQuality(
      people,
      params,
      1,
      6.5,
      50,
    );
    merge(broad);
  }

  return [...candidates.values()];
}

async function filterMoviesOnSelectedProviders<T extends { movie: Movie }>(
  items: T[],
  region: string,
  selectedProviderIds: number[],
  limit: number,
): Promise<T[]> {
  const providerIds = new Set(expandProviderIds(selectedProviderIds));
  const verified: T[] = [];
  for (
    let offset = 0;
    offset < items.length && verified.length < limit;
    offset += 6
  ) {
    const batch = items.slice(offset, offset + 6);
    const responses = await Promise.allSettled(
      batch.map((item) =>
        getTmdb<TmdbAvailability>(
          `/movie/${item.movie.id}/watch/providers`,
          {},
          6 * 60 * 60 * 1000,
        ),
      ),
    );
    responses.forEach((response, index) => {
      if (response.status !== "fulfilled") return;
      const availability = response.value.results?.[region];
      const onSelected = [
        ...(availability?.flatrate ?? []),
        ...(availability?.free ?? []),
        ...(availability?.ads ?? []),
      ].some((provider) => providerIds.has(provider.provider_id));
      if (onSelected) verified.push(batch[index]);
    });
  }
  return verified.slice(0, limit);
}

async function getAvailableSimilarMovies(
  candidates: SimilarMovie[],
  region: string,
  selectedProviderIds: number[],
  excludeIds: number[],
  minRating: number,
  minVoteCount: number,
  maxChecks: number,
  checkedIds: Set<number>,
): Promise<SimilarMovie[]> {
  const excluded = new Set(excludeIds);
  const providerIds = new Set(expandProviderIds(selectedProviderIds));
  const eligible = candidates.filter(
    ({ movie }) =>
      !excluded.has(movie.id) &&
      !checkedIds.has(movie.id) &&
      (movie.vote_average ?? 0) >= minRating &&
      (movie.vote_count ?? 0) >= minVoteCount,
  );
  const available: SimilarMovie[] = [];

  for (
    let offset = 0;
    offset < eligible.length && offset < maxChecks && available.length < 20;
    offset += 4
  ) {
    const batch = eligible.slice(offset, Math.min(offset + 4, maxChecks));
    for (const candidate of batch) checkedIds.add(candidate.movie.id);
    const responses = await Promise.allSettled(
      batch.map(({ movie }) =>
        getTmdb<TmdbAvailability>(
          `/movie/${movie.id}/watch/providers`,
          {},
          6 * 60 * 60 * 1000,
        ),
      ),
    );

    responses.forEach((response, index) => {
      if (response.status !== "fulfilled") return;
      const availability = response.value.results?.[region];
      const availableOnSelectedProvider = [
        ...(availability?.flatrate ?? []),
        ...(availability?.free ?? []),
        ...(availability?.ads ?? []),
      ].some((provider) => providerIds.has(provider.provider_id));
      if (availableOnSelectedProvider) available.push(batch[index]);
    });
  }

  return available;
}

async function getSimilarDirectorCandidates(options: {
  people: WatchedPeople;
  combinedSeeds: number[];
  preferredGenres: number[];
  params: Record<string, string | number>;
  rotation: number;
  excludedDirectorIds: Set<number>;
  recentDirectorIds: Set<number>;
  excludedMovieIds: Set<number>;
  limit: number;
}): Promise<DirectorCandidate[]> {
  const {
    people,
    combinedSeeds,
    preferredGenres,
    params,
    rotation,
    excludedDirectorIds,
    recentDirectorIds,
    excludedMovieIds,
    limit,
  } = options;

  const actorSlice = pickRotatedSlice(people.actorIds, 6, rotation, 601);
  const similarSeeds = pickRotatedSlice(combinedSeeds, 4, rotation, 602);
  const genreSlice = pickRotatedSlice(
    preferredGenres,
    Math.min(2, preferredGenres.length),
    rotation,
    603,
  );
  const actorPage = (rotation % 3) + 1;
  const similarPage = (Math.floor(rotation / 3) % 2) + 1;
  const genrePage = (rotation % 6) + 1;

  const highRatedProviderParams: Record<string, string | number> = {
    ...params,
    sort_by: "vote_average.desc",
  };

  const actorDiscoverPromise =
    actorSlice.length > 0
      ? getPersonDiscoverCandidates(
          { actorIds: actorSlice, directorIds: [] },
          highRatedProviderParams,
          actorPage,
        )
      : Promise.resolve([] as PersonDiscoverCandidate[]);

  const similarMoviesPromise =
    similarSeeds.length > 0
      ? getSimilarMovies(similarSeeds, similarPage)
      : Promise.resolve([] as SimilarMovie[]);

  const genreDiscoverPromise =
    genreSlice.length > 0
      ? (async (): Promise<TmdbMovie[]> => {
          const genreParams: Record<string, string | number> = {
            ...highRatedProviderParams,
            with_genres: genreSlice.join("|"),
            "vote_average.gte": 7.4,
            "vote_count.gte": 300,
          };
          const primary = await getTmdb<TmdbList<TmdbMovie>>(
            "/discover/movie",
            { ...genreParams, page: genrePage },
            10 * 60 * 1000,
          );
          if ((primary.results ?? []).length >= 6 || genrePage === 1) {
            return primary.results ?? [];
          }
          const fallback = await getTmdb<TmdbList<TmdbMovie>>(
            "/discover/movie",
            { ...genreParams, page: 1 },
            10 * 60 * 1000,
          );
          return [...(primary.results ?? []), ...(fallback.results ?? [])];
        })()
      : Promise.resolve([] as TmdbMovie[]);

  const [actorRes, similarRes, genreRes] = await Promise.allSettled([
    actorDiscoverPromise,
    similarMoviesPromise,
    genreDiscoverPromise,
  ]);

  type SeededDirectorMovie = {
    movie: TmdbMovie;
    sourceBonus: number;
    affinityWeight: number;
  };
  const mergedMovies = new Map<number, SeededDirectorMovie>();
  const addCandidateMovie = (
    movie: TmdbMovie,
    sourceBonus: number,
    affinityWeight: number,
  ) => {
    if (excludedMovieIds.has(movie.id)) return;
    const existing = mergedMovies.get(movie.id);
    if (existing) {
      existing.sourceBonus += sourceBonus * 0.5;
      existing.affinityWeight = Math.max(existing.affinityWeight, affinityWeight);
    } else {
      mergedMovies.set(movie.id, { movie, sourceBonus, affinityWeight });
    }
  };

  if (actorRes.status === "fulfilled") {
    for (const candidate of actorRes.value) {
      if (
        (candidate.movie.vote_average ?? 0) >= 7.0 &&
        (candidate.movie.vote_count ?? 0) >= 120
      ) {
        addCandidateMovie(candidate.movie, 0.45, 1.5);
      }
    }
  }
  if (similarRes.status === "fulfilled") {
    for (const candidate of similarRes.value) {
      if (
        (candidate.movie.vote_average ?? 0) >= 7.2 &&
        (candidate.movie.vote_count ?? 0) >= 150
      ) {
        addCandidateMovie(candidate.movie, 0.4 + candidate.matchedSeeds * 0.15, 1.4);
      }
    }
  }
  if (genreRes.status === "fulfilled") {
    for (const movie of genreRes.value) {
      if ((movie.vote_average ?? 0) >= 7.2 && (movie.vote_count ?? 0) >= 200) {
        addCandidateMovie(movie, 0.25, 1.15);
      }
    }
  }

  const movieCandidates = [...mergedMovies.values()]
    .sort((a, b) => {
      const scoreA =
        bayesianRating(a.movie.vote_average ?? 0, a.movie.vote_count ?? 0) +
        a.sourceBonus +
        itemJitter(a.movie.id, rotation, 0.3);
      const scoreB =
        bayesianRating(b.movie.vote_average ?? 0, b.movie.vote_count ?? 0) +
        b.sourceBonus +
        itemJitter(b.movie.id, rotation, 0.3);
      return scoreB - scoreA;
    })
    .slice(0, 20);

  if (movieCandidates.length === 0) return [];

  const directorScores = new Map<
    number,
    { profile: DirectorProfile; score: number; matches: number }
  >();

  for (let offset = 0; offset < movieCandidates.length; offset += 6) {
    const batch = movieCandidates.slice(offset, offset + 6);
    const responses = await Promise.allSettled(
      batch.map(({ movie }) =>
        getTmdb<TmdbCredits>(
          `/movie/${movie.id}/credits`,
          { language: "it-IT" },
          12 * 60 * 60 * 1000,
        ),
      ),
    );

    responses.forEach((response, index) => {
      if (response.status !== "fulfilled") return;
      const candidate = batch[index];
      const positionWeight = 1 / Math.log2(offset + index + 2);
      const qualityFactor =
        0.7 +
        normalizedQuality(
          candidate.movie.vote_average ?? 0,
          candidate.movie.vote_count ?? 0,
        ) *
          0.6;
      for (const person of response.value.crew ?? []) {
        if (
          person.job !== "Director" ||
          !person.name?.trim() ||
          excludedDirectorIds.has(person.id)
        ) {
          continue;
        }
        const current = directorScores.get(person.id) ?? {
          profile: {
            id: person.id,
            name: person.name.trim(),
            profilePath: person.profile_path ?? null,
          },
          score: 0,
          matches: 0,
        };
        current.score += positionWeight * candidate.affinityWeight * qualityFactor;
        current.matches += 1;
        directorScores.set(person.id, current);
      }
    });
  }

  const ranked = [...directorScores.values()].sort(
    (a, b) => b.score - a.score || b.matches - a.matches,
  );
  const pool = ranked.slice(0, Math.max(limit * 2, 16));
  return prioritizeFresh(
    pool,
    (entry) => entry.profile.id,
    recentDirectorIds,
    rotation * 13 + 5,
  )
    .slice(0, limit)
    .map(({ profile }) => ({
      id: profile.id,
      source: "similar",
      profile,
    }));
}

async function loadDirectorPicks(
  candidates: DirectorCandidate[],
  region: string,
  providerIds: number[],
  excludeMovieIds: number[],
  rotation: number,
): Promise<DirectorRecommendation[]> {
  const maxMoviesPerDirector = 4;
  type HydratedDirectorPick = {
    director: DirectorProfile;
    source: DirectorRecommendation["source"];
    movies: SimilarMovie[];
  };
  const hydrated: Array<HydratedDirectorPick | null> = [];
  for (let offset = 0; offset < candidates.length; offset += 4) {
    const batch = await Promise.all(
      candidates.slice(offset, offset + 4).map(async (candidate) => {
        const [personResult, movieCreditsResult] = await Promise.allSettled([
          candidate.profile
            ? Promise.resolve(null)
            : getTmdb<TmdbPersonDetails>(
                `/person/${candidate.id}`,
                { language: "it-IT" },
                12 * 60 * 60 * 1000,
              ),
          getTmdb<TmdbPersonMovieCredits>(
            `/person/${candidate.id}/movie_credits`,
            { language: "it-IT" },
            12 * 60 * 60 * 1000,
          ),
        ]);

        const person =
          personResult.status === "fulfilled" ? personResult.value : null;
        const director =
          candidate.profile ??
          (person?.name?.trim()
            ? {
                id: candidate.id,
                name: person.name.trim(),
                profilePath: person.profile_path ?? null,
              }
            : null);
        if (!director || movieCreditsResult.status !== "fulfilled") return null;

        const uniqueMovies = new Map<number, TmdbMovie>();
        for (const movie of movieCreditsResult.value.crew ?? []) {
          if (
            movie.job === "Director" &&
            (movie.vote_average ?? 0) >= 7.0 &&
            (movie.vote_count ?? 0) >= 100
          ) {
            uniqueMovies.set(movie.id, movie);
          }
        }

        const rankedMovies = [...uniqueMovies.values()].sort((a, b) => {
          const scoreA =
            bayesianRating(a.vote_average ?? 0, a.vote_count ?? 0) +
            itemJitter(a.id, rotation, 0.35);
          const scoreB =
            bayesianRating(b.vote_average ?? 0, b.vote_count ?? 0) +
            itemJitter(b.id, rotation, 0.35);
          return scoreB - scoreA;
        });
        const movies = rankedMovies.map((movie, index) => ({
          movie,
          matchedSeeds: 0,
          rankScore: 1 / (index + 1),
        }));

        return { director, source: candidate.source, movies };
      }),
    );
    hydrated.push(...batch);
  }

  const selectedMovieIds = new Set(excludeMovieIds);
  const picks: DirectorRecommendation[] = [];
  for (const item of hydrated) {
    if (!item) continue;
    const checkedIds = new Set<number>();
    let available = await getAvailableSimilarMovies(
      item.movies,
      region,
      providerIds,
      [...selectedMovieIds],
      7.0,
      100,
      16,
      checkedIds,
    );
    if (available.length < maxMoviesPerDirector) {
      const additional = await getAvailableSimilarMovies(
        item.movies,
        region,
        providerIds,
        [...selectedMovieIds],
        7.0,
        100,
        16,
        checkedIds,
      );
      available = [...available, ...additional];
    }

    const movies = available
      .slice(0, maxMoviesPerDirector)
      .map(({ movie }) => mapMovie(movie));
    movies.forEach((movie) => selectedMovieIds.add(movie.id));
    picks.push({ director: item.director, source: item.source, movies });
  }
  return picks;
}

export type DirectorFilmography = {
  director: DirectorProfile & {
    biography: string | null;
    birthday: string | null;
    deathday: string | null;
    placeOfBirth: string | null;
    averageRating: number | null;
  };
  signatureMovie: Movie | null;
  movies: Movie[];
};

export async function loadDirectorFilmography(
  directorId: number,
): Promise<DirectorFilmography> {
  const [person, credits] = await Promise.all([
    getTmdb<TmdbPersonDetails>(
      `/person/${directorId}`,
      { language: "it-IT" },
      12 * 60 * 60 * 1000,
    ),
    getTmdb<TmdbPersonMovieCredits>(
      `/person/${directorId}/movie_credits`,
      { language: "it-IT" },
      12 * 60 * 60 * 1000,
    ),
  ]);
  const unique = new Map<number, TmdbMovie>();
  for (const movie of credits.crew ?? []) {
    if (movie.job === "Director" && movie.title?.trim()) {
      unique.set(movie.id, movie);
    }
  }
  const rawMovies = [...unique.values()];

  const ratedPool = rawMovies.filter(
    (movie) => (movie.vote_average ?? 0) > 0 && (movie.vote_count ?? 0) >= 20,
  );
  const fallbackPool =
    ratedPool.length > 0
      ? ratedPool
      : rawMovies.filter((movie) => (movie.vote_average ?? 0) > 0);
  const averageRating =
    fallbackPool.length > 0
      ? Number(
          (
            fallbackPool.reduce(
              (sum, movie) => sum + (movie.vote_average ?? 0),
              0,
            ) / fallbackPool.length
          ).toFixed(1),
        )
      : null;

  const signatureCandidates =
    rawMovies.filter(
      (movie) => (movie.vote_average ?? 0) > 0 && (movie.vote_count ?? 0) >= 50,
    ).length > 0
      ? rawMovies.filter(
          (movie) =>
            (movie.vote_average ?? 0) > 0 && (movie.vote_count ?? 0) >= 50,
        )
      : fallbackPool;

  const signatureScore = (movie: TmdbMovie) =>
    (movie.vote_average ?? 0) +
    Math.min(1.4, Math.log10(Math.max(1, movie.vote_count ?? 1)) * 0.28);

  const bestRaw =
    signatureCandidates.length > 0
      ? [...signatureCandidates].sort(
          (a, b) =>
            signatureScore(b) - signatureScore(a) ||
            (b.vote_count ?? 0) - (a.vote_count ?? 0),
        )[0]
      : null;

  const movies = rawMovies
    .sort((a, b) => {
      const dateA = a.release_date || "0000";
      const dateB = b.release_date || "0000";
      return dateB.localeCompare(dateA);
    })
    .slice(0, 80)
    .map(mapMovie);

  return {
    director: {
      id: directorId,
      name: person.name?.trim() || "Regista",
      profilePath: person.profile_path ?? null,
      biography: person.biography?.trim() || null,
      birthday: person.birthday?.trim() || null,
      deathday: person.deathday?.trim() || null,
      placeOfBirth: person.place_of_birth?.trim() || null,
      averageRating,
    },
    signatureMovie: bestRaw ? mapMovie(bestRaw) : null,
    movies,
  };
}

export async function loadMoviesOnProviders(
  movieIds: number[],
  providerIds: number[],
  region = "IT",
): Promise<number[]> {
  const wanted = new Set(expandProviderIds(providerIds));
  const available: number[] = [];
  for (let offset = 0; offset < movieIds.length; offset += 6) {
    const batch = movieIds.slice(offset, offset + 6);
    const responses = await Promise.allSettled(
      batch.map((movieId) =>
        getTmdb<TmdbAvailability>(
          `/movie/${movieId}/watch/providers`,
          {},
          6 * 60 * 60 * 1000,
        ),
      ),
    );
    responses.forEach((response, index) => {
      if (response.status !== "fulfilled") return;
      const info = response.value.results?.[region];
      const onSelected = [
        ...(info?.flatrate ?? []),
        ...(info?.free ?? []),
        ...(info?.ads ?? []),
      ].some((provider) => wanted.has(provider.provider_id));
      if (onSelected) available.push(batch[index]);
    });
  }
  return available;
}

export async function loadMoviesAvailableInRegion(
  movieIds: number[],
  region = "IT",
): Promise<number[]> {
  const available: number[] = [];
  for (let offset = 0; offset < movieIds.length; offset += 6) {
    const batch = movieIds.slice(offset, offset + 6);
    const responses = await Promise.allSettled(
      batch.map((movieId) =>
        getTmdb<TmdbAvailability>(
          `/movie/${movieId}/watch/providers`,
          {},
          6 * 60 * 60 * 1000,
        ),
      ),
    );
    responses.forEach((response, index) => {
      if (response.status !== "fulfilled") return;
      const info = response.value.results?.[region];
      const anywhere = [
        ...(info?.flatrate ?? []),
        ...(info?.free ?? []),
        ...(info?.ads ?? []),
        ...(info?.rent ?? []),
        ...(info?.buy ?? []),
      ];
      if (anywhere.length > 0) available.push(batch[index]);
    });
  }
  return available;
}

export async function resolveMoviesByTitle(
  items: Array<{ title: string; year: number }>,
): Promise<Array<Movie | null>> {
  const resolveOne = async (item: {
    title: string;
    year: number;
  }): Promise<Movie | null> => {
    const yearOf = (movie: TmdbMovie) =>
      Number((movie.release_date ?? "").slice(0, 4)) || 0;
    const cleanStr = (s?: string) =>
      s ? s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() : "";

    const titleMatchScore = (targetTitle: string, movie: TmdbMovie): number => {
      const target = cleanStr(targetTitle);
      const t = cleanStr(movie.title);
      const ot = cleanStr(movie.original_title);

      if (t === target || ot === target) return 1000;
      if (
        t.startsWith(`${target} `) ||
        ot.startsWith(`${target} `) ||
        t.endsWith(` ${target}`) ||
        ot.endsWith(` ${target}`)
      ) {
        return 700 - Math.min(300, Math.abs(t.length - target.length));
      }
      const wordsT = t.split(" ");
      const wordsOT = ot.split(" ");
      if (wordsT.includes(target) || wordsOT.includes(target)) {
        return 400 - Math.min(300, Math.abs(t.length - target.length));
      }
      if (t.includes(target) || ot.includes(target)) return 50;
      return 0;
    };

    // I film sono scelti a mano: basta trovare quello giusto per titolo e anno
    // dando priorità assoluta alla corrispondenza del titolo per evitare che
    // film con parole simili (es. LEGO DC... Cosmic Clash) scavalchino il titolo esatto.
    const pick = (
      results: TmdbMovie[],
      tolerance: number,
    ): TmdbMovie | null => {
      const close = results.filter(
        (movie) =>
          Boolean(movie.release_date) &&
          Math.abs(yearOf(movie) - item.year) <= tolerance,
      );
      if (close.length === 0) return null;
      close.sort((a, b) => {
        const scoreDiff =
          titleMatchScore(item.title, b) - titleMatchScore(item.title, a);
        if (scoreDiff !== 0) return scoreDiff;
        const yearDiff =
          Math.abs(yearOf(a) - item.year) - Math.abs(yearOf(b) - item.year);
        if (yearDiff !== 0) return yearDiff;
        return (b.vote_count ?? 0) - (a.vote_count ?? 0);
      });
      return close[0] ?? null;
    };
    const search = (params: Record<string, string | number>) =>
      getTmdb<TmdbList<TmdbMovie>>(
        "/search/movie",
        {
          query: item.title,
          language: "it-IT",
          include_adult: "false",
          ...params,
        },
        24 * 60 * 60 * 1000,
      ).then((response) => response.results ?? []);

    try {
      const withYear = pick(await search({ primary_release_year: item.year }), 1);
      if (withYear) return mapMovie(withYear);
      const sameYear = pick(await search({ year: item.year }), 1);
      if (sameYear) return mapMovie(sameYear);
      const anyYear = pick(await search({}), 2);
      return anyYear ? mapMovie(anyYear) : null;
    } catch {
      return null;
    }
  };

  const results: Array<Movie | null> = [];
  for (let offset = 0; offset < items.length; offset += 6) {
    const batch = await Promise.all(
      items.slice(offset, offset + 6).map(resolveOne),
    );
    results.push(...batch);
  }
  return results;
}

export async function loadMovieCredits(
  movieId: number,
): Promise<MovieCreditsResponse> {
  const details = await getTmdb<TmdbMovieDetails>(
    `/movie/${movieId}`,
    { language: "it-IT", append_to_response: "credits" },
    12 * 60 * 60 * 1000,
  );
  const credits = details.credits ?? {};
  const directors = [
    ...new Set(
      (credits.crew ?? [])
        .filter((person) => person.job === "Director")
        .map((person) => person.name?.trim())
        .filter((name): name is string => Boolean(name)),
    ),
  ].slice(0, 2);
  const cast = (credits.cast ?? [])
    .slice()
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .map((person) => person.name?.trim())
    .filter((name): name is string => Boolean(name))
    .slice(0, 5);
  const runtime =
    typeof details.runtime === "number" &&
    Number.isInteger(details.runtime) &&
    details.runtime > 0
      ? details.runtime
      : null;

  return { movieId, directors, cast, runtime };
}

export async function handleClientApiRequest(
  urlPath: string,
): Promise<unknown> {
  const url = new URL(urlPath, "https://local-app.internal");
  const path = url.pathname;
  const searchParams = url.searchParams;

  if (path === "/api/healthz") {
    const result: HealthStatus = { status: "ok" };
    return result;
  }

  if (path === "/api/movies/search") {
    const query = searchParams.get("query")?.trim();
    if (!query) {
      throw new ClientMovieError(400, "invalid_search", "Inserisci un titolo da cercare.");
    }
    const page = searchParams.has("page") ? Number(searchParams.get("page")) : 1;
    const region = (searchParams.get("region") ?? "IT").toUpperCase();
    const payload = await getTmdb<TmdbList<TmdbMovie>>("/search/movie", {
      query,
      page,
      language: "it-IT",
      region,
      include_adult: "false",
    });
    return parseListResponse(payload);
  }

  if (path === "/api/movies/director-search") {
    const query = searchParams.get("query")?.trim() ?? "";
    if (query.length < 2) {
      throw new ClientMovieError(
        400,
        "invalid_director_search",
        "Scrivi almeno due lettere per cercare un regista.",
      );
    }
    const limit = searchParams.has("limit")
      ? Math.max(1, Math.min(20, Number(searchParams.get("limit")) || 8))
      : 8;
    const payload = await getTmdb<{
      results?: Array<{
        id: number;
        name?: string;
        profile_path?: string | null;
        known_for_department?: string;
        known_for?: Array<{ title?: string; name?: string; media_type?: string }>;
      }>;
    }>(
      "/search/person",
      { query, language: "it-IT", include_adult: "false", page: 1 },
      60 * 60 * 1000,
    );
    const directors = (payload.results ?? [])
      .filter(
        (person) => person.known_for_department === "Directing" && person.name,
      )
      .map((person) => ({
        id: person.id,
        name: person.name ?? "",
        profilePath: person.profile_path ?? null,
        knownFor: (person.known_for ?? [])
          .filter((item) => item.media_type === "movie" && item.title)
          .slice(0, 3)
          .map((item) => item.title as string),
      }));
    return {
      results: directors.slice(0, limit),
      totalResults: directors.length,
    };
  }

  if (path === "/api/movies/providers") {
    const region = (searchParams.get("region") ?? "IT").toUpperCase();
    const payload = await getTmdb<{ results?: TmdbProvider[] }>(
      "/watch/providers/movie",
      { language: "it-IT", watch_region: region },
      12 * 60 * 60 * 1000,
    );
    const results = (payload.results ?? [])
      .map(mapProvider)
      .sort(
        (a, b) =>
          a.displayPriority - b.displayPriority || a.name.localeCompare(b.name),
      );
    const result: MovieProviderListResponse = { region, results };
    return result;
  }

  if (path === "/api/movies/recommendations") {
    const pageNumber = searchParams.has("page") ? Number(searchParams.get("page")) : 1;
    const rotation = searchParams.has("rotation")
      ? Math.max(0, Number(searchParams.get("rotation")) || 0)
      : 0;
    const region = (searchParams.get("region") ?? "IT").toUpperCase();
    const taste = searchParams.get("taste") ?? undefined;
    const strictGenres = searchParams.get("strictGenres") === "true";
    const genres = [
      ...new Set([...parseIds(searchParams.get("genreIds")), ...inferGenres(taste)]),
    ];
    const genreSet = new Set(genres);
    const providers = parseIds(searchParams.get("providerIds"));
    const watchedSeedIds = parseIds(searchParams.get("seedMovieIds")).slice(0, 40);
    const savedSeedIds = parseIds(searchParams.get("savedMovieIds")).slice(0, 40);
    const excludeIds = parseIds(searchParams.get("excludeIds"));

    if (providers.length === 0) {
      throw new ClientMovieError(
        400,
        "streaming_provider_required",
        "Seleziona almeno una piattaforma per ricevere consigli.",
      );
    }

    const combinedSeeds = interleaveUnique(savedSeedIds, watchedSeedIds);
    const similarSeeds = pickRotatedSlice(combinedSeeds, 6, rotation, 101);
    const similarPage =
      pageNumber === 1 ? (Math.floor(rotation / 3) % 2) + 1 : pageNumber;
    const peopleSeeds = pickRotatedSlice(combinedSeeds, 18, rotation, 202);
    const personPage = pageNumber === 1 ? (rotation % 2) + 1 : pageNumber;

    const discoverStrategies = [
      { sort_by: "vote_average.desc", "vote_average.gte": 7.4, "vote_count.gte": 300 },
      { sort_by: "vote_count.desc", "vote_average.gte": 7.5, "vote_count.gte": 500 },
      { sort_by: "popularity.desc", "vote_average.gte": 7.3, "vote_count.gte": 250 },
    ] as const;
    const primaryStrategy = discoverStrategies[rotation % discoverStrategies.length];
    const initialDiscoverPage =
      pageNumber === 1 ? (rotation % 5) + 1 : pageNumber + (rotation % 3);

    const providerParams: Record<string, string | number> = {
      language: "it-IT",
      region,
      include_adult: "false",
      sort_by: primaryStrategy.sort_by,
      with_watch_providers: expandProviderIds(providers).join("|"),
      with_watch_monetization_types: "flatrate|free|ads",
      watch_region: region,
    };

    const discoverGenres =
      !strictGenres && genres.length > 2
        ? pickRotatedSlice(genres, Math.min(3, genres.length), rotation, 401)
        : genres;
    const params: Record<string, string | number> = {
      ...providerParams,
      "vote_average.gte": primaryStrategy["vote_average.gte"],
      "vote_count.gte": primaryStrategy["vote_count.gte"],
    };
    if (discoverGenres.length > 0) {
      params.with_genres = discoverGenres.join("|");
    }

    const discoveryPagePromise = getTmdb<TmdbList<TmdbMovie>>(
      "/discover/movie",
      { ...params, page: initialDiscoverPage },
      3 * 60 * 1000,
    );
    const similarMoviesPromise = getSimilarMovies(similarSeeds, similarPage);
    const watchedPeoplePromise = getWatchedPeople(peopleSeeds, {
      maxSeedMovies: 18,
      maxActors: 12,
      maxDirectors: 10,
    });
    const [discoveryPage, similarMovies, watchedPeople] = await Promise.all([
      discoveryPagePromise,
      similarMoviesPromise,
      watchedPeoplePromise,
    ]);

    const activePeople: WatchedPeople = {
      actorIds: pickRotatedSlice(watchedPeople.actorIds, 6, rotation, 301),
      directorIds: pickRotatedSlice(watchedPeople.directorIds, 4, rotation, 302),
    };
    const checkedSimilarIds = new Set<number>();
    const [relatedMovies, personCandidates] = await Promise.all([
      getAvailableSimilarMovies(
        similarMovies,
        region,
        providers,
        excludeIds,
        7.0,
        100,
        32,
        checkedSimilarIds,
      ),
      getPersonDiscoverCandidates(activePeople, providerParams, personPage),
    ]);
    const relaxedRelatedMovies =
      relatedMovies.length < 20
        ? await getAvailableSimilarMovies(
            similarMovies,
            region,
            providers,
            excludeIds,
            6.5,
            50,
            32,
            checkedSimilarIds,
          )
        : [];

    type ScoredMovie = {
      movie: Movie;
      matchedSeeds: number;
      rankScore: number;
      matchedActors: boolean;
      matchedDirectors: boolean;
      voteCount: number;
    };
    const movieResults = new Map<number, ScoredMovie>();
    let totalPages = discoveryPage.total_pages ?? 0;
    let totalResults = discoveryPage.total_results ?? 0;
    const excluded = new Set(excludeIds);

    const addMovie = (
      movie: TmdbMovie,
      signals: {
        matchedSeeds?: number;
        rankScore?: number;
        matchedActors?: boolean;
        matchedDirectors?: boolean;
      } = {},
    ) => {
      if (excluded.has(movie.id)) return;
      if (
        strictGenres &&
        genreSet.size > 0 &&
        !(movie.genre_ids ?? []).some((id) => genreSet.has(id))
      ) {
        return;
      }
      const current = movieResults.get(movie.id);
      if (current) {
        current.matchedSeeds = Math.max(
          current.matchedSeeds,
          signals.matchedSeeds ?? 0,
        );
        current.rankScore = Math.max(current.rankScore, signals.rankScore ?? 0);
        current.matchedActors ||= signals.matchedActors ?? false;
        current.matchedDirectors ||= signals.matchedDirectors ?? false;
        return;
      }
      movieResults.set(movie.id, {
        movie: mapMovie(movie),
        matchedSeeds: signals.matchedSeeds ?? 0,
        rankScore: signals.rankScore ?? 0,
        matchedActors: signals.matchedActors ?? false,
        matchedDirectors: signals.matchedDirectors ?? false,
        voteCount: movie.vote_count ?? 0,
      });
    };

    for (const candidate of [...relatedMovies, ...relaxedRelatedMovies]) {
      addMovie(candidate.movie, {
        matchedSeeds: candidate.matchedSeeds,
        rankScore: candidate.rankScore,
      });
    }
    for (const candidate of personCandidates) {
      addMovie(candidate.movie, {
        matchedActors: candidate.matchedActors,
        matchedDirectors: candidate.matchedDirectors,
      });
    }

    const qualityLevels: Array<{
      sort_by: string;
      "vote_average.gte": number;
      "vote_count.gte": number;
      minCandidatesToStop: number;
    }> = [
      { ...primaryStrategy, minCandidatesToStop: 24 },
      {
        sort_by: "vote_average.desc",
        "vote_average.gte": 7.0,
        "vote_count.gte": 120,
        minCandidatesToStop: 20,
      },
      {
        sort_by: "vote_average.desc",
        "vote_average.gte": 6.6,
        "vote_count.gte": 60,
        minCandidatesToStop: 16,
      },
    ];

    for (const [qualityIndex, quality] of qualityLevels.entries()) {
      if (movieResults.size >= quality.minCandidatesToStop) break;
      const qualityParams: Record<string, string | number> = {
        ...params,
        sort_by: quality.sort_by,
        "vote_average.gte": quality["vote_average.gte"],
        "vote_count.gte": quality["vote_count.gte"],
      };
      const scannedPages = new Set<number>();
      let pagesFetched = 0;
      const maxPagesToScan = 5;

      const buildPageOrder = (maxAvailablePages: number): number[] => {
        const order: number[] = [];
        const startPage =
          qualityIndex === 0 ? initialDiscoverPage : 1;
        const cap = Math.max(1, Math.min(500, maxAvailablePages));
        for (let p = Math.min(startPage, cap); p <= cap && order.length < maxPagesToScan; p += 1) {
          order.push(p);
        }
        for (let p = 1; p < Math.min(startPage, cap) && order.length < maxPagesToScan; p += 1) {
          order.push(p);
        }
        return order;
      };

      if (qualityIndex === 0) {
        scannedPages.add(initialDiscoverPage);
        pagesFetched += 1;
        for (const movie of discoveryPage.results ?? []) {
          addMovie(movie);
        }
      }

      const candidatePages = buildPageOrder(
        qualityIndex === 0 ? totalPages || 1 : 500,
      );
      let levelTotalPages = qualityIndex === 0 ? totalPages : 0;
      let levelTotalResults = qualityIndex === 0 ? totalResults : 0;

      for (const scanPage of candidatePages) {
        if (movieResults.size >= quality.minCandidatesToStop || pagesFetched >= maxPagesToScan) {
          break;
        }
        if (scannedPages.has(scanPage)) continue;
        scannedPages.add(scanPage);
        pagesFetched += 1;

        const payload = await getTmdb<TmdbList<TmdbMovie>>(
          "/discover/movie",
          { ...qualityParams, page: scanPage },
          3 * 60 * 1000,
        );
        levelTotalPages = payload.total_pages ?? levelTotalPages;
        levelTotalResults = payload.total_results ?? levelTotalResults;
        if (qualityIndex === 0) {
          totalPages = levelTotalPages;
          totalResults = levelTotalResults;
        } else if (levelTotalPages > totalPages) {
          totalPages = levelTotalPages;
          totalResults = levelTotalResults;
        }

        for (const movie of payload.results ?? []) {
          addMovie(movie);
        }

        if (scanPage >= levelTotalPages && qualityIndex > 0) {
          break;
        }
      }

      if (
        movieResults.size >= quality.minCandidatesToStop ||
        (levelTotalResults === 0 && qualityIndex === qualityLevels.length - 1)
      ) {
        break;
      }
    }

    const rankedMovies = [...movieResults.values()];
    const combinedScore = (item: ScoredMovie) => {
      const quality = normalizedQuality(item.movie.voteAverage, item.voteCount);
      const artistAffinity = Math.min(
        1,
        (item.matchedDirectors ? 0.65 : 0) + (item.matchedActors ? 0.45 : 0),
      );
      const seedAffinity = Math.min(
        1,
        (item.matchedSeeds / 3) * 0.65 + (item.rankScore / 3) * 0.35,
      );
      const matchedGenreCount =
        genreSet.size > 0
          ? item.movie.genreIds.filter((id) => genreSet.has(id)).length
          : 0;
      const genreAffinity =
        genreSet.size > 0
          ? Math.min(1, matchedGenreCount / Math.min(2, genreSet.size))
          : 0;
      const jitter = itemJitter(item.movie.id, rotation, 0.12);
      return (
        quality * 0.48 +
        artistAffinity * 0.24 +
        seedAffinity * 0.16 +
        genreAffinity * 0.12 +
        jitter
      );
    };
    rankedMovies.sort(
      (a, b) =>
        combinedScore(b) - combinedScore(a) ||
        bayesianRating(b.movie.voteAverage, b.voteCount) -
          bayesianRating(a.movie.voteAverage, a.voteCount) ||
        b.voteCount - a.voteCount,
    );

    // Doppio controllo: TMDB discover a volte include film non realmente
    // disponibili sulle piattaforme scelte, quindi verifichiamo ogni film.
    const verifiedMovies = await filterMoviesOnSelectedProviders(
      rankedMovies,
      region,
      providers,
      20,
    );

    const response: MovieSearchResponse = {
      results: verifiedMovies.map((item) => item.movie),
      page: pageNumber,
      totalPages,
      totalResults,
    };
    return response;
  }

  if (path === "/api/movies/director-discoveries") {
    const region = (searchParams.get("region") ?? "IT").toUpperCase();
    const providerIds = parseIds(searchParams.get("providerIds"));
    const rotation = searchParams.has("rotation")
      ? Math.max(0, Number(searchParams.get("rotation")) || 0)
      : 0;
    const discoveryPage = (rotation % 12) + 1;
    if (providerIds.length === 0) {
      throw new ClientMovieError(
        400,
        "streaming_provider_required",
        "Seleziona almeno una piattaforma per scoprire i registi.",
      );
    }

    const watchedMovieIds = parseIds(searchParams.get("watchedMovieIds"));
    const savedMovieIds = parseIds(searchParams.get("savedMovieIds"));
    const followedDirectorIds = parseIds(searchParams.get("followedDirectorIds"));
    const recentDirectorIds = new Set(
      parseIds(searchParams.get("excludeDirectorIds")),
    );
    const preferredGenres = [
      ...new Set([
        ...parseIds(searchParams.get("genreIds")),
        ...inferGenres(searchParams.get("taste") ?? undefined),
      ]),
    ];
    const excludedMovieIds = [
      ...new Set([
        ...watchedMovieIds,
        ...savedMovieIds,
        ...parseIds(searchParams.get("excludeMovieIds")),
      ]),
    ];

    const discoverStrategies = [
      { sort_by: "vote_average.desc", "vote_average.gte": 7.6, "vote_count.gte": 400 },
      { sort_by: "vote_count.desc", "vote_average.gte": 7.5, "vote_count.gte": 700 },
      { sort_by: "popularity.desc", "vote_average.gte": 7.3, "vote_count.gte": 300 },
    ] as const;
    const primaryStrategy = discoverStrategies[rotation % discoverStrategies.length];

    const baseProviderParams: Record<string, string | number> = {
      language: "it-IT",
      region,
      watch_region: region,
      include_adult: "false",
      with_watch_providers: expandProviderIds(providerIds).join("|"),
      with_watch_monetization_types: "flatrate|free|ads",
    };
    const discoverParams: Record<string, string | number> = {
      ...baseProviderParams,
      ...primaryStrategy,
    };

    const combinedSeeds = interleaveUnique(savedMovieIds, watchedMovieIds);
    const selectedSeeds = pickRotatedSlice(combinedSeeds, 24, rotation, 501);

    const [watchedPeople, popularMoviesPrimary] = await Promise.all([
      getWatchedPeople(selectedSeeds, {
        maxSeedMovies: 24,
        maxActors: 14,
        maxDirectors: 16,
      }),
      getTmdb<TmdbList<TmdbMovie>>(
        "/discover/movie",
        { ...discoverParams, page: discoveryPage },
        30 * 60 * 1000,
      ),
    ]);

    let popularMovieCandidates = (popularMoviesPrimary.results ?? []).slice(0, 20);
    if (popularMovieCandidates.length < 6 && discoveryPage > 1) {
      const fallbackPopular = await getTmdb<TmdbList<TmdbMovie>>(
        "/discover/movie",
        { ...discoverParams, page: 1 },
        30 * 60 * 1000,
      );
      const seenPopular = new Set(popularMovieCandidates.map((m) => m.id));
      for (const movie of fallbackPopular.results ?? []) {
        if (!seenPopular.has(movie.id)) {
          popularMovieCandidates.push(movie);
          seenPopular.add(movie.id);
        }
      }
      popularMovieCandidates = popularMovieCandidates.slice(0, 20);
    }

    const usedDirectorIds = new Set<number>();
    const followedCandidates = prioritizeFresh(
      followedDirectorIds,
      (id) => id,
      recentDirectorIds,
      rotation * 13 + 1,
    )
      .slice(0, 3)
      .map((id) => ({ id, source: "followed" as const }));
    for (const candidate of followedCandidates) {
      usedDirectorIds.add(candidate.id);
    }

    const watchedCandidates = prioritizeFresh(
      watchedPeople.directorIds.filter((id) => !usedDirectorIds.has(id)),
      (id) => id,
      recentDirectorIds,
      rotation * 13 + 2,
    )
      .slice(0, 5)
      .map((id) => ({ id, source: "watched" as const }));
    for (const candidate of watchedCandidates) {
      usedDirectorIds.add(candidate.id);
    }
    const personalizedCandidates: DirectorCandidate[] = [
      ...followedCandidates,
      ...watchedCandidates,
    ];

    const similarCandidates = await getSimilarDirectorCandidates({
      people: watchedPeople,
      combinedSeeds,
      preferredGenres,
      params: baseProviderParams,
      rotation,
      excludedDirectorIds: usedDirectorIds,
      recentDirectorIds,
      excludedMovieIds: new Set(excludedMovieIds),
      limit: 10,
    });
    for (const candidate of similarCandidates.slice(0, 5)) {
      if (usedDirectorIds.has(candidate.id)) continue;
      usedDirectorIds.add(candidate.id);
      personalizedCandidates.push(candidate);
    }

    const popularDirectorProfiles = new Map<number, DirectorProfile>();
    for (let offset = 0; offset < popularMovieCandidates.length; offset += 6) {
      const movieBatch = popularMovieCandidates.slice(offset, offset + 6);
      const creditResponses = await Promise.allSettled(
        movieBatch.map((movie) =>
          getTmdb<TmdbCredits>(
            `/movie/${movie.id}/credits`,
            { language: "it-IT" },
            12 * 60 * 60 * 1000,
          ),
        ),
      );
      creditResponses.forEach((response) => {
        if (response.status !== "fulfilled") return;
        for (const person of response.value.crew ?? []) {
          if (
            person.job !== "Director" ||
            !person.name?.trim() ||
            usedDirectorIds.has(person.id) ||
            popularDirectorProfiles.has(person.id)
          ) {
            continue;
          }
          popularDirectorProfiles.set(person.id, {
            id: person.id,
            name: person.name.trim(),
            profilePath: person.profile_path ?? null,
          });
        }
      });
    }

    const discoverCandidates: DirectorCandidate[] = prioritizeFresh(
      [...popularDirectorProfiles.values()],
      (profile) => profile.id,
      recentDirectorIds,
      rotation * 13 + 7,
    )
      .slice(0, 10)
      .map((profile) => ({
        id: profile.id,
        source: "popular" as const,
        profile,
      }));

    const picks = await loadDirectorPicks(
      [...personalizedCandidates, ...discoverCandidates],
      region,
      providerIds,
      excludedMovieIds,
      rotation,
    );

    const response: DirectorDiscoveriesResponse = {
      personalized: picks
        .filter(
          (pick) =>
            pick.source !== "popular" &&
            (pick.source === "followed" || pick.movies.length > 0),
        )
        .slice(0, 8),
      discover: picks
        .filter((pick) => pick.source === "popular" && pick.movies.length > 0)
        .slice(0, 6),
    };
    return response;
  }

  if (path === "/api/movies/credits/batch") {
    const rawMovieIds = parseIds(searchParams.get("movieIds"));
    if (rawMovieIds.length === 0) {
      throw new ClientMovieError(400, "invalid_movie_ids", "Inserisci da 1 a 20 ID film validi.");
    }
    const movieIds = [...new Set(rawMovieIds)].slice(0, 20);
    const results: MovieCreditsResponse[] = [];
    for (let index = 0; index < movieIds.length; index += 6) {
      const batch = await Promise.all(
        movieIds
          .slice(index, index + 6)
          .map((movieId) => loadMovieCredits(movieId)),
      );
      results.push(...batch);
    }
    const response: MovieCreditsBatchResponse = { results };
    return response;
  }

  if (path === "/api/movies/credits") {
    const movieId = Number(searchParams.get("movieId"));
    if (!Number.isInteger(movieId) || movieId <= 0) {
      throw new ClientMovieError(400, "invalid_movie_id", "Il film richiesto non è valido.");
    }
    return loadMovieCredits(movieId);
  }

  if (path === "/api/movies/availability") {
    const movieId = Number(searchParams.get("movieId"));
    if (!Number.isInteger(movieId) || movieId <= 0) {
      throw new ClientMovieError(400, "invalid_movie_id", "Il film richiesto non è valido.");
    }
    const region = (searchParams.get("region") ?? "IT").toUpperCase();
    const payload = await getTmdb<TmdbAvailability>(
      `/movie/${movieId}/watch/providers`,
      {},
      6 * 60 * 60 * 1000,
    );
    const availability = payload.results?.[region];
    const providers = new Map<number, MovieProvider>();
    for (const provider of [
      ...(availability?.flatrate ?? []),
      ...(availability?.free ?? []),
      ...(availability?.ads ?? []),
    ]) {
      const mapped = mapProvider(provider);
      // Unifica "Amazon Prime Video with Ads" (2100) / ID 9 sotto "Amazon Prime Video" (119)
      if (mapped.id === 2100 || mapped.id === 9) {
        if (!providers.has(119)) {
          providers.set(119, {
            ...mapped,
            id: 119,
            name: "Amazon Prime Video",
          });
        }
        continue;
      }
      providers.set(mapped.id, mapped);
    }
    const response: MovieAvailabilityResponse = {
      movieId,
      region,
      providers: [...providers.values()].sort(
        (a, b) =>
          a.displayPriority - b.displayPriority || a.name.localeCompare(b.name),
      ),
      link: availability?.link ?? null,
    };
    return response;
  }

  throw new ClientMovieError(404, "not_found", `Route non trovata: ${path}`);
}

export type InTheaters = { nowPlaying: Movie[]; upcoming: Movie[] };

export async function loadInTheaters(region = "IT"): Promise<InTheaters> {
  const today = new Date().toISOString().slice(0, 10);
  const fetchPages = async (path: string): Promise<Movie[]> => {
    const load = (page: number) =>
      getTmdb<{ results?: TmdbMovie[] }>(
        path,
        { language: "it-IT", region, page },
        30 * 60 * 1000,
      );
    const first = await load(1);
    const second = await load(2).catch(() => ({ results: [] as TmdbMovie[] }));
    const pages = [first, second];
    const seen = new Set<number>();
    const movies: Movie[] = [];
    for (const page of pages) {
      for (const item of page.results ?? []) {
        if (seen.has(item.id) || !item.poster_path) continue;
        seen.add(item.id);
        movies.push(mapMovie(item));
      }
    }
    return movies;
  };
  const [nowPlaying, upcomingRaw] = await Promise.all([
    fetchPages("/movie/now_playing"),
    fetchPages("/movie/upcoming"),
  ]);
  const nowIds = new Set(nowPlaying.map((movie) => movie.id));
  const upcoming = upcomingRaw
    .filter((movie) => !nowIds.has(movie.id) && movie.releaseDate >= today)
    .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate));
  return { nowPlaying, upcoming };
}
