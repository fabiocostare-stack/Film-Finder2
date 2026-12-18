import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import {
  getSearchMoviesQueryKey,
  useGetMovieRecommendations,
  useSearchMovies,
} from "@workspace/api-client-react";
import type {
  GetMovieRecommendationsParams,
  Movie,
  SearchMoviesParams,
} from "@workspace/api-client-react";
import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FilmCard } from "@/components/FilmCard";
import { ProfileShortcut } from "@/components/ProfileShortcut";
import {
  CatalogNotice,
  getCatalogErrorMessage,
} from "@/components/CatalogNotice";
import { useColors } from "@/hooks/useColors";
import { useMovieCredits } from "@/hooks/useMovieCredits";
import { usePreferences } from "@/context/PreferencesContext";

const MAX_VISIBLE_MOVIES = 30;
let nextFeedSessionId = 0;

type RecommendationProfile = {
  providerIds: string;
  seedMovieIds: string;
  savedMovieIds: string;
  genreIds: string;
  taste: string;
  rotation: number;
  strictGenres: boolean;
  moodExcludeIds: number[];
};

type MoodKey =
  | "all"
  | "thriller"
  | "comedy"
  | "drama"
  | "scifi"
  | "action"
  | "romance"
  | "horror"
  | "animation";

const MOOD_OPTIONS: Array<{
  key: MoodKey;
  label: string;
  icon:
    | "compass"
    | "eye"
    | "smile"
    | "feather"
    | "cpu"
    | "zap"
    | "heart"
    | "moon"
    | "film";
  genreIds: number[];
}> = [
  { key: "all", label: "Per te", icon: "compass", genreIds: [] },
  {
    key: "thriller",
    label: "Thriller & Giallo",
    icon: "eye",
    genreIds: [53, 9648, 80],
  },
  { key: "comedy", label: "Commedia", icon: "smile", genreIds: [35] },
  { key: "drama", label: "Dramma", icon: "feather", genreIds: [18] },
  {
    key: "scifi",
    label: "Sci-Fi & Fantasy",
    icon: "cpu",
    genreIds: [878, 14],
  },
  {
    key: "action",
    label: "Azione & Avventura",
    icon: "zap",
    genreIds: [28, 12],
  },
  { key: "romance", label: "Romantico", icon: "heart", genreIds: [10749] },
  { key: "horror", label: "Horror", icon: "moon", genreIds: [27] },
  { key: "animation", label: "Animazione", icon: "film", genreIds: [16] },
];

function getPreferredGenres(
  watchedMovies: Movie[],
  savedMovies: Movie[],
): number[] {
  const weights = new Map<number, number>();
  const addMovies = (movies: Movie[], weightScale: number) => {
    movies.slice(0, 60).forEach((movie, index) => {
      const recencyWeight = weightScale / (1 + index * 0.08);
      for (const genreId of new Set(movie.genreIds)) {
        weights.set(genreId, (weights.get(genreId) ?? 0) + recencyWeight);
      }
    });
  };
  addMovies(watchedMovies, 1);
  addMovies(savedMovies, 1.15);
  return [...weights.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, 6)
    .map(([genreId]) => genreId);
}

export default function HomeScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const {
    preferences,
    isReady,
    markShown,
    toggleWatchedMovie,
    toggleSavedMovie,
    dismissMovie,
    clearRecommendationHistory,
  } = usePreferences();
  const [draft, setDraft] = useState<string>("");
  const [submitted, setSubmitted] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [feedGeneration, setFeedGeneration] = useState<number>(0);
  const [feedSessionId] = useState<number>(() => ++nextFeedSessionId);
  const [feedProfile, setFeedProfile] = useState<RecommendationProfile | null>(
    null,
  );
  const [feedMovies, setFeedMovies] = useState<Movie[]>([]);
  const [totalPages, setTotalPages] = useState<number>(0);
  const feedMoviesRef = useRef<Movie[]>([]);
  const appendedPageRef = useRef<number>(0);
  const requestedPageRef = useRef<number | null>(null);
  const previousPreferenceKeyRef = useRef<string | null>(null);
  const rotationRef = useRef<number>(Math.floor(Math.random() * 1000));
  const moodShownByKeyRef = useRef<Record<string, number[]>>({});
  const hasSelectedProviders = preferences.selectedProviders.length > 0;
  const searchParams: SearchMoviesParams = {
    query: submitted,
    page: 1,
    region: "IT",
  };
  const search = useSearchMovies(searchParams, {
    query: {
      enabled: submitted.trim().length >= 2,
      queryKey: getSearchMoviesQueryKey(searchParams),
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });
  const searchCredits = useMovieCredits(
    search.data?.results.map((movie) => movie.id) ?? [],
  );
  const showingSearch = submitted.trim().length >= 2;
  const submitSearch = () => {
    const query = draft.trim();
    if (query.length >= 2) {
      setSubmitted(query);
      Keyboard.dismiss();
    }
  };
  const clearSearch = () => {
    setDraft("");
    setSubmitted("");
  };
  const [selectedMood, setSelectedMood] = useState<MoodKey>("all");
  const activeMood = useMemo(
    () =>
      MOOD_OPTIONS.find((item) => item.key === selectedMood) ?? MOOD_OPTIONS[0],
    [selectedMood],
  );
  const preferredGenres = useMemo(
    () =>
      getPreferredGenres(preferences.watchedMovies, preferences.savedMovies),
    [preferences.savedMovies, preferences.watchedMovies],
  );
  const currentProfile = useMemo<Omit<RecommendationProfile, "rotation" | "moodExcludeIds">>(() => {
    const isAll = activeMood.key === "all";
    const moodGenreSet = new Set(activeMood.genreIds);
    const matchesMood = (movie: Movie) =>
      movie.genreIds.some((id) => moodGenreSet.has(id));

    const watchedSeeds = isAll
      ? preferences.watchedMovies.slice(0, 30)
      : (() => {
          const matched = preferences.watchedMovies
            .filter(matchesMood)
            .slice(0, 30);
          return matched.length > 0
            ? matched
            : preferences.watchedMovies.slice(0, 15);
        })();
    const savedSeeds = isAll
      ? preferences.savedMovies.slice(0, 30)
      : (() => {
          const matched = preferences.savedMovies
            .filter(matchesMood)
            .slice(0, 30);
          return matched.length > 0
            ? matched
            : preferences.savedMovies.slice(0, 15);
        })();

    return {
      providerIds: preferences.selectedProviders
        .map((provider) => provider.id)
        .join(","),
      seedMovieIds: watchedSeeds.map((movie) => movie.id).join(","),
      savedMovieIds: savedSeeds.map((movie) => movie.id).join(","),
      genreIds: isAll ? preferredGenres.join(",") : activeMood.genreIds.join(","),
      taste: isAll ? preferences.taste.trim() : "",
      strictGenres: !isAll,
    };
  }, [
    activeMood,
    preferredGenres,
    preferences.savedMovies,
    preferences.selectedProviders,
    preferences.taste,
    preferences.watchedMovies,
  ]);
  const currentProfileRef = useRef<
    Omit<RecommendationProfile, "rotation" | "moodExcludeIds">
  >(currentProfile);
  currentProfileRef.current = currentProfile;
  const preferenceKey = useMemo(
    () =>
      JSON.stringify([
        preferences.selectedProviders
          .map((provider) => provider.id)
          .sort((a, b) => a - b),
        preferences.taste.trim(),
        preferences.historyRevision,
        selectedMood,
      ]),
    [
      preferences.historyRevision,
      preferences.selectedProviders,
      preferences.taste,
      selectedMood,
    ],
  );

  const watchedIds = useMemo(
    () => new Set(preferences.watchedMovies.map((movie) => movie.id)),
    [preferences.watchedMovies],
  );
  const savedIds = useMemo(
    () => new Set(preferences.savedMovies.map((movie) => movie.id)),
    [preferences.savedMovies],
  );
  const excludedIds = useMemo(
    () =>
      [
        ...(selectedMood === "all"
          ? preferences.shownMovieIds
          : (feedProfile?.moodExcludeIds ?? [])),
        ...preferences.dismissedMovieIds,
        ...preferences.watchedMovies.map((movie) => movie.id),
        ...preferences.savedMovies.map((movie) => movie.id),
      ]
        .slice(-900)
        .join(","),
    [
      feedProfile?.moodExcludeIds,
      preferences.dismissedMovieIds,
      preferences.watchedMovies,
      preferences.savedMovies,
      preferences.shownMovieIds,
      selectedMood,
    ],
  );
  const buildSnapshotProfile = useCallback(
    (nextRotation: number): RecommendationProfile => ({
      ...currentProfileRef.current,
      rotation: nextRotation,
      moodExcludeIds:
        selectedMood === "all"
          ? []
          : [...(moodShownByKeyRef.current[selectedMood] ?? [])],
    }),
    [selectedMood],
  );
  const startNewFeed = useCallback(() => {
    const nextRotation = (rotationRef.current + 1) % 1_000_000;
    rotationRef.current = nextRotation;
    feedMoviesRef.current = [];
    setFeedMovies([]);
    setTotalPages(0);
    setPage(1);
    appendedPageRef.current = 0;
    requestedPageRef.current = null;
    setFeedProfile(buildSnapshotProfile(nextRotation));
    setFeedGeneration((current) => current + 1);
  }, [buildSnapshotProfile]);

  useEffect(() => {
    if (!isReady) return;
    if (previousPreferenceKeyRef.current === null) {
      previousPreferenceKeyRef.current = preferenceKey;
      setFeedProfile(buildSnapshotProfile(rotationRef.current));
      return;
    }
    if (previousPreferenceKeyRef.current !== preferenceKey) {
      previousPreferenceKeyRef.current = preferenceKey;
      startNewFeed();
    }
  }, [buildSnapshotProfile, isReady, preferenceKey, startNewFeed]);

  const queryParams = useMemo<GetMovieRecommendationsParams>(
    () => ({
      region: "IT",
      page,
      providerIds: feedProfile?.providerIds ?? "",
      seedMovieIds: feedProfile?.seedMovieIds || undefined,
      savedMovieIds: feedProfile?.savedMovieIds || undefined,
      genreIds: feedProfile?.genreIds || undefined,
      excludeIds: excludedIds || undefined,
      taste: feedProfile?.taste || undefined,
      rotation: feedProfile?.rotation,
      strictGenres: feedProfile?.strictGenres || undefined,
    }),
    [excludedIds, feedProfile, page],
  );
  const recommendations = useGetMovieRecommendations(queryParams, {
    query: {
      enabled:
        isReady &&
        preferences.platformSetupComplete &&
        hasSelectedProviders &&
        feedProfile !== null,
      queryKey: ["movie-recommendations", feedSessionId, feedGeneration, page],
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });
  const movieCredits = useMovieCredits(feedMovies.map((movie) => movie.id));

  useEffect(() => {
    const response = recommendations.data;
    if (
      !response ||
      response.page !== page ||
      appendedPageRef.current === page
    ) {
      return;
    }

    appendedPageRef.current = page;
    requestedPageRef.current = null;
    setTotalPages(response.totalPages);

    const existingIds = new Set(feedMoviesRef.current.map((movie) => movie.id));
    const additions = response.results
      .filter(
        (movie) =>
          !existingIds.has(movie.id) &&
          !watchedIds.has(movie.id) &&
          !savedIds.has(movie.id),
      )
      .slice(0, Math.max(0, MAX_VISIBLE_MOVIES - feedMoviesRef.current.length));
    if (additions.length === 0) {
      if (selectedMood !== "all" && page === 1) {
        moodShownByKeyRef.current[selectedMood] = [];
      }
      return;
    }

    const nextMovies = [...feedMoviesRef.current, ...additions];
    feedMoviesRef.current = nextMovies;
    setFeedMovies(nextMovies);
    if (selectedMood === "all") {
      markShown(additions.map((movie) => movie.id));
    } else {
      const prev = moodShownByKeyRef.current[selectedMood] ?? [];
      moodShownByKeyRef.current[selectedMood] = [
        ...new Set([...prev, ...additions.map((movie) => movie.id)]),
      ].slice(-120);
    }
  }, [markShown, page, recommendations.data, savedIds, selectedMood, watchedIds]);

  useEffect(() => {
    const filtered = feedMoviesRef.current.filter(
      (movie) => !watchedIds.has(movie.id) && !savedIds.has(movie.id),
    );
    if (filtered.length !== feedMoviesRef.current.length) {
      feedMoviesRef.current = filtered;
      setFeedMovies(filtered);
    }
  }, [watchedIds, savedIds]);

  useEffect(() => {
    if (recommendations.isError) requestedPageRef.current = null;
  }, [recommendations.isError]);

  const requestNextPage = useCallback(() => {
    if (
      !feedProfile ||
      !hasSelectedProviders ||
      recommendations.isFetching ||
      recommendations.isError ||
      requestedPageRef.current !== null ||
      feedMoviesRef.current.length >= MAX_VISIBLE_MOVIES ||
      page >= totalPages
    ) {
      return;
    }

    const nextPage = Math.min(page + 1, 500);
    if (nextPage === page) return;
    requestedPageRef.current = nextPage;
    setPage(nextPage);
  }, [
    feedProfile,
    hasSelectedProviders,
    page,
    recommendations.isError,
    recommendations.isFetching,
    totalPages,
  ]);

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (feedMoviesRef.current.length === 0) return;
      const { contentOffset, contentSize, layoutMeasurement } =
        event.nativeEvent;
      if (
        contentOffset.y + layoutMeasurement.height >=
        contentSize.height - 320
      ) {
        requestNextPage();
      }
    },
    [requestNextPage],
  );

  const movieCount = feedMovies.length;
  const paddingTop = Platform.OS === "web" ? 67 : insets.top + 10;
  const resetRecommendations = useCallback(() => {
    clearRecommendationHistory();
  }, [clearRecommendationHistory]);

  return (
    <ScrollView
      style={[styles.screen, { backgroundColor: colors.background }]}
      contentContainerStyle={[
        styles.content,
        {
          paddingTop,
          paddingBottom: Platform.OS === "web" ? 110 : 36,
        },
      ]}
      showsVerticalScrollIndicator={false}
      onScroll={showingSearch ? undefined : handleScroll}
      scrollEventThrottle={16}
    >
      <View style={styles.topline}>
        <View style={styles.topCopy}>
          <Text style={[styles.eyebrow, { color: colors.primary }]}>
            TITOLI
          </Text>
          <Text style={[styles.pageTitle, { color: colors.foreground }]}>
            Cosa guardiamo?
          </Text>
        </View>
        <ProfileShortcut />
      </View>

      <LinearGradient
        colors={[colors.accent, colors.card]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.feature}
      >
        <View style={styles.featureCopy}>
          <Text style={[styles.featureLabel, { color: colors.primary }]}>
            IL TUO PROSSIMO FILM
          </Text>
          <Text style={[styles.featureTitle, { color: colors.foreground }]}>
            Meno scroll. Più cinema.
          </Text>
          <Text style={[styles.featureBody, { color: colors.mutedForeground }]}>
            Solo sui servizi che hai, scelti sui tuoi gusti.
          </Text>
        </View>
        <View style={[styles.reelMark, { backgroundColor: colors.primary }]}>
          <Feather name="film" size={18} color={colors.primaryForeground} />
        </View>
      </LinearGradient>

      <View
        style={[
          styles.searchBox,
          { borderColor: colors.border, backgroundColor: colors.card },
        ]}
      >
        <Feather name="search" size={18} color={colors.mutedForeground} />
        <TextInput
          testID="movie-search-input"
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={submitSearch}
          placeholder="Titolo del film"
          placeholderTextColor={colors.mutedForeground}
          returnKeyType="search"
          autoCapitalize="sentences"
          accessibilityLabel="Cerca un film per titolo"
          style={[styles.searchInput, { color: colors.foreground }]}
        />
        {draft.length > 0 ? (
          <Pressable
            testID="clear-movie-search"
            accessibilityRole="button"
            accessibilityLabel="Cancella la ricerca"
            onPress={clearSearch}
            style={({ pressed }) => [
              styles.clearButton,
              { borderColor: colors.border, opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Feather name="x" size={14} color={colors.mutedForeground} />
          </Pressable>
        ) : null}
        <Pressable
          testID="movie-search-submit"
          accessibilityRole="button"
          accessibilityLabel="Avvia la ricerca"
          onPress={submitSearch}
          disabled={draft.trim().length < 2}
          style={({ pressed }) => [
            styles.searchAction,
            {
              backgroundColor: colors.primary,
              opacity: pressed ? 0.7 : draft.trim().length < 2 ? 0.5 : 1,
            },
          ]}
        >
          <Feather name="arrow-up" size={17} color={colors.primaryForeground} />
        </Pressable>
      </View>

      {showingSearch ? (
        <>
          <View style={styles.sectionHeading}>
            <View style={styles.topCopy}>
              <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
                Risultati per “{submitted}”
              </Text>
              <Text
                style={[
                  styles.sectionSubtitle,
                  { color: colors.mutedForeground },
                ]}
              >
                {search.isLoading
                  ? "Cerco nel catalogo…"
                  : search.data
                    ? `${search.data.totalResults.toLocaleString("it-IT")} film trovati`
                    : "Ricerca nel catalogo"}
              </Text>
            </View>
            <Pressable
              testID="back-to-feed"
              accessibilityRole="button"
              accessibilityLabel="Torna ai film per te"
              onPress={clearSearch}
              style={({ pressed }) => [
                styles.iconButton,
                { borderColor: colors.border, opacity: pressed ? 0.65 : 1 },
              ]}
            >
              <Feather name="x" size={16} color={colors.primary} />
            </Pressable>
          </View>

          {search.isLoading ? (
            <View style={[styles.loadingPanel, { borderColor: colors.border }]}>
              <ActivityIndicator color={colors.primary} />
              <Text
                style={[styles.loadingText, { color: colors.mutedForeground }]}
              >
                Cerco nel catalogo…
              </Text>
            </View>
          ) : search.isError ? (
            <CatalogNotice
              title="Ricerca non disponibile"
              message={getCatalogErrorMessage(
                search.error,
                "Non è stato possibile raggiungere il catalogo. Verifica la connessione e riprova.",
              )}
              onRetry={() => void search.refetch()}
            />
          ) : search.data?.results.length ? (
            <View style={styles.movieList}>
              {search.data.results.map((movie) => (
                <FilmCard
                  key={movie.id}
                  movie={movie}
                  credits={searchCredits.creditsByMovieId.get(movie.id)}
                  creditsLoading={
                    searchCredits.isFetching &&
                    !searchCredits.creditsByMovieId.has(movie.id)
                  }
                  isWatched={preferences.watchedMovies.some(
                    (item) => item.id === movie.id,
                  )}
                  isSaved={preferences.savedMovies.some(
                    (item) => item.id === movie.id,
                  )}
                  onToggleWatched={toggleWatchedMovie}
                  onToggleSave={toggleSavedMovie}
                />
              ))}
            </View>
          ) : (
            <View style={[styles.emptyPanel, { borderColor: colors.border }]}>
              <Feather name="film" size={22} color={colors.primary} />
              <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
                Nessun film trovato
              </Text>
              <Text style={[styles.emptyBody, { color: colors.mutedForeground }]}>
                Nessun risultato per “{submitted}”. Prova con un altro titolo,
                anche nella lingua originale.
              </Text>
            </View>
          )}
        </>
      ) : (
        <>
          <View style={styles.moodSection}>
            <Text style={[styles.moodLabel, { color: colors.mutedForeground }]}>
              CHE SERATA È?
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.moodChips}
            >
              {MOOD_OPTIONS.map((option) => {
                const selected = selectedMood === option.key;
                return (
                  <Pressable
                    key={option.key}
                    testID={`mood-chip-${option.key}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => setSelectedMood(option.key)}
                    style={({ pressed }) => [
                      styles.moodChip,
                      {
                        backgroundColor: selected ? colors.accent : colors.card,
                        borderColor: selected ? colors.primary : colors.border,
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Feather
                      name={option.icon}
                      size={13}
                      color={selected ? colors.primary : colors.mutedForeground}
                    />
                    <Text
                      style={[
                        styles.moodChipText,
                        {
                          color: selected
                            ? colors.primary
                            : colors.mutedForeground,
                          fontFamily: selected
                            ? "Inter_600SemiBold"
                            : "Inter_500Medium",
                        },
                      ]}
                    >
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>

          <View style={styles.sectionHeading}>
            <View>
              <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
                {activeMood.key === "all" ? "Scelti per te" : activeMood.label}
              </Text>
              <Text
                style={[
                  styles.sectionSubtitle,
                  { color: colors.mutedForeground },
                ]}
              >
                {movieCount}/{MAX_VISIBLE_MOVIES} film · solo sui tuoi servizi
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Ricarica tutti i consigli"
              testID="refresh-recommendations"
              disabled={!hasSelectedProviders || recommendations.isFetching}
              onPress={startNewFeed}
              style={({ pressed }) => [
                styles.iconButton,
                {
                  borderColor: colors.border,
                  opacity:
                    pressed ||
                    !hasSelectedProviders ||
                    recommendations.isFetching
                      ? 0.65
                      : 1,
                },
              ]}
            >
              {recommendations.isFetching ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Feather name="shuffle" size={17} color={colors.primary} />
              )}
            </Pressable>
          </View>

          {!isReady ||
          (hasSelectedProviders &&
            feedMovies.length === 0 &&
            (feedProfile === null || recommendations.isLoading)) ? (
            <View style={[styles.loadingPanel, { borderColor: colors.border }]}>
              <ActivityIndicator color={colors.primary} />
              <Text
                style={[styles.loadingText, { color: colors.mutedForeground }]}
              >
                Prepariamo i tuoi consigli…
              </Text>
            </View>
          ) : !hasSelectedProviders ? (
            <View style={[styles.emptyPanel, { borderColor: colors.border }]}>
              <Feather name="tv" size={24} color={colors.primary} />
              <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
                Scegli dove guardare
              </Text>
              <Text
                style={[styles.emptyBody, { color: colors.mutedForeground }]}
              >
                Per mostrarti solo film disponibili per te, seleziona almeno una
                piattaforma nel profilo.
              </Text>
              <Pressable
                accessibilityRole="button"
                testID="choose-streaming-platforms"
                onPress={() => router.push("/profile")}
                style={({ pressed }) => [
                  styles.secondaryButton,
                  { borderColor: colors.border, opacity: pressed ? 0.75 : 1 },
                ]}
              >
                <Text
                  style={[
                    styles.secondaryButtonText,
                    { color: colors.foreground },
                  ]}
                >
                  Scegli piattaforme
                </Text>
              </Pressable>
            </View>
          ) : recommendations.isError && movieCount === 0 ? (
            <CatalogNotice
              title="Catalogo non disponibile"
              message={getCatalogErrorMessage(
                recommendations.error,
                "Non è stato possibile caricare i consigli. Verifica la connessione e riprova.",
              )}
              onRetry={() => void recommendations.refetch()}
            />
          ) : movieCount === 0 ? (
            <View style={[styles.emptyPanel, { borderColor: colors.border }]}>
              <Feather name="film" size={24} color={colors.primary} />
              <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
                Nessun titolo nuovo in questo gruppo
              </Text>
              <Text
                style={[styles.emptyBody, { color: colors.mutedForeground }]}
              >
                I film già mostrati, salvati da guardare o segnati come visti
                sono esclusi. Prova un altro gruppo o azzera la cronologia dei
                consigli.
              </Text>
              <Pressable
                accessibilityRole="button"
                testID="load-more-recommendations-empty"
                disabled={page >= totalPages || recommendations.isFetching}
                onPress={requestNextPage}
                style={({ pressed }) => [
                  styles.secondaryButton,
                  {
                    borderColor: colors.border,
                    opacity:
                      pressed ||
                      page >= totalPages ||
                      recommendations.isFetching
                        ? 0.5
                        : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.secondaryButtonText,
                    { color: colors.foreground },
                  ]}
                >
                  Cerca altri film
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={resetRecommendations}
                style={({ pressed }) => [
                  styles.textButton,
                  { opacity: pressed ? 0.65 : 1 },
                ]}
              >
                <Text
                  style={[styles.textButtonText, { color: colors.primary }]}
                >
                  Azzera la cronologia
                </Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.movieList}>
              {feedMovies.map((movie) => (
                <FilmCard
                  key={movie.id}
                  movie={movie}
                  credits={movieCredits.creditsByMovieId.get(movie.id)}
                  creditsLoading={
                    movieCredits.isFetching &&
                    !movieCredits.creditsByMovieId.has(movie.id)
                  }
                  isWatched={preferences.watchedMovies.some(
                    (item) => item.id === movie.id,
                  )}
                  isSaved={preferences.savedMovies.some(
                    (item) => item.id === movie.id,
                  )}
                  onToggleWatched={toggleWatchedMovie}
                  onToggleSave={toggleSavedMovie}
                  onDismiss={(movie) => {
                    dismissMovie(movie);
                    const nextMovies = feedMoviesRef.current.filter(
                      (item) => item.id !== movie.id,
                    );
                    feedMoviesRef.current = nextMovies;
                    setFeedMovies(nextMovies);
                  }}
                />
              ))}
              {recommendations.isError ? (
                <CatalogNotice
                  title="Altri film non disponibili"
                  message={getCatalogErrorMessage(
                    recommendations.error,
                    "Non è stato possibile caricare altri consigli. Riprova.",
                  )}
                  onRetry={() => void recommendations.refetch()}
                />
              ) : recommendations.isFetching ? (
                <View
                  style={[styles.loadingPanel, { borderColor: colors.border }]}
                >
                  <ActivityIndicator color={colors.primary} />
                  <Text
                    style={[
                      styles.loadingText,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    Aggiungiamo altri film…
                  </Text>
                </View>
              ) : movieCount >= MAX_VISIBLE_MOVIES ? (
                <View
                  style={[styles.emptyPanel, { borderColor: colors.border }]}
                >
                  <Feather
                    name="check-circle"
                    size={22}
                    color={colors.primary}
                  />
                  <Text
                    style={[styles.emptyTitle, { color: colors.foreground }]}
                  >
                    Hai raggiunto i 30 film
                  </Text>
                  <Text
                    style={[
                      styles.emptyBody,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    Ricarica per iniziare una nuova lista di consigli.
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    testID="reload-recommendations-at-limit"
                    onPress={startNewFeed}
                    style={({ pressed }) => [
                      styles.secondaryButton,
                      {
                        borderColor: colors.border,
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.secondaryButtonText,
                        { color: colors.foreground },
                      ]}
                    >
                      Ricarica tutti i consigli
                    </Text>
                  </Pressable>
                </View>
              ) : page < totalPages ? (
                <Pressable
                  accessibilityRole="button"
                  testID="load-more-recommendations"
                  onPress={requestNextPage}
                  style={({ pressed }) => [
                    styles.secondaryButton,
                    styles.loadMoreButton,
                    { borderColor: colors.border, opacity: pressed ? 0.75 : 1 },
                  ]}
                >
                  <Feather
                    name="chevrons-down"
                    size={16}
                    color={colors.primary}
                  />
                  <Text
                    style={[
                      styles.secondaryButtonText,
                      { color: colors.foreground },
                    ]}
                  >
                    Carica altri film
                  </Text>
                </Pressable>
              ) : (
                <Text
                  style={[
                    styles.feedEndText,
                    { color: colors.mutedForeground },
                  ]}
                >
                  Hai raggiunto la fine dei risultati disponibili.
                </Text>
              )}
            </View>
          )}
        </>
      )}

      <Text style={[styles.footer, { color: colors.mutedForeground }]}>
        I consigli si adattano ai film che hai già visto e alle piattaforme che
        selezioni.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: 20, gap: 16 },
  topline: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  topCopy: { flex: 1 },
  toplineActions: { alignItems: "flex-end", gap: 8 },
  eyebrow: { fontSize: 11, fontFamily: "Inter_700Bold", letterSpacing: 2.5 },
  pageTitle: {
    marginTop: 6,
    fontSize: 26,
    lineHeight: 31,
    letterSpacing: -0.8,
    fontFamily: "Inter_700Bold",
  },
  regionBadge: {
    marginTop: 5,
    paddingVertical: 7,
    paddingHorizontal: 9,
    borderWidth: 1,
    borderRadius: 999,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  regionText: { fontSize: 9, fontFamily: "Inter_700Bold", letterSpacing: 0.8 },
  feature: {
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 15,
    overflow: "hidden",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  featureCopy: { flex: 1, paddingRight: 8 },
  featureLabel: {
    fontSize: 9,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1.4,
  },
  featureTitle: {
    marginTop: 3,
    fontSize: 16,
    lineHeight: 20,
    letterSpacing: -0.3,
    fontFamily: "Inter_700Bold",
  },
  featureBody: { marginTop: 3, fontSize: 11.5, lineHeight: 16 },
  reelMark: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "-8deg" }],
  },
  searchBox: {
    minHeight: 58,
    paddingLeft: 16,
    paddingRight: 7,
    borderWidth: 1,
    borderRadius: 17,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
  },
  searchAction: {
    flexShrink: 0,
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  clearButton: {
    width: 26,
    height: 26,
    borderWidth: 1,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  moodSection: {
    gap: 8,
  },
  moodLabel: {
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1.5,
  },
  moodChips: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 2,
  },
  moodChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  moodChipText: {
    fontSize: 12,
  },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  sectionTitle: {
    fontSize: 21,
    fontFamily: "Inter_700Bold",
    letterSpacing: -0.4,
  },
  sectionSubtitle: { marginTop: 4, fontSize: 12 },
  iconButton: {
    width: 42,
    height: 42,
    borderWidth: 1,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  movieList: { gap: 14 },
  loadMoreButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  feedEndText: {
    paddingVertical: 12,
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
  },
  loadingPanel: {
    minHeight: 120,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  loadingText: { fontSize: 13 },
  emptyPanel: {
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 20,
    padding: 24,
    gap: 12,
  },
  emptyTitle: {
    fontSize: 17,
    fontFamily: "Inter_600SemiBold",
    textAlign: "center",
  },
  emptyBody: { fontSize: 13, lineHeight: 20, textAlign: "center" },
  secondaryButton: {
    marginTop: 4,
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 18,
  },
  secondaryButtonText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  textButton: { padding: 8 },
  textButtonText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  footer: {
    fontSize: 11,
    lineHeight: 17,
    textAlign: "center",
    paddingHorizontal: 18,
  },
});
