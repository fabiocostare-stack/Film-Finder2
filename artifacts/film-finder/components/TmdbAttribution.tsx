import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useColors } from "@/hooks/useColors";

const TMDB_URL = "https://www.themoviedb.org";

export function TmdbAttribution({ compact = false }: { compact?: boolean }) {
  const colors = useColors();

  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel="Dati del catalogo forniti da The Movie Database (TMDB)"
      onPress={() => void Linking.openURL(TMDB_URL)}
      style={({ pressed }) => [
        styles.container,
        compact ? styles.containerCompact : null,
        {
          borderColor: colors.border,
          backgroundColor: colors.card,
          opacity: pressed ? 0.75 : 1,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.tmdbBadge}>
          <Text style={styles.tmdbBadgeText}>TMDB</Text>
        </View>
        <Text style={[styles.title, { color: colors.foreground }]}>
          The Movie Database
        </Text>
        <Feather
          name="external-link"
          size={12}
          color={colors.mutedForeground}
          style={styles.externalIcon}
        />
      </View>
      <Text style={[styles.notice, { color: colors.mutedForeground }]}>
        Questo prodotto usa l’API TMDB ma non è approvato né certificato da
        TMDB.
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 14,
    borderWidth: 1,
    borderRadius: 16,
    gap: 8,
  },
  containerCompact: {
    padding: 12,
    borderRadius: 14,
    gap: 6,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  tmdbBadge: {
    backgroundColor: "#0d253f",
    borderColor: "#01b4e4",
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  tmdbBadgeText: {
    color: "#90cea1",
    fontSize: 10,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1,
  },
  title: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
  },
  externalIcon: {
    marginLeft: "auto",
  },
  notice: {
    fontSize: 11,
    lineHeight: 16,
  },
});
