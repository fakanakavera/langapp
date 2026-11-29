import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, StyleSheet, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Image as ExpoImage } from 'expo-image';

import { generateExamplePhrases, getAiStatus } from '@/ai/engine';
import { CardBlock } from '@/components/card-block';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { UiButton } from '@/components/ui-button';
import { addExample, getEntry, listExamples, listInflections, listKnownLemmas, listReviewsForEntry, resetCardDueDate, setEntryImageUrl } from '@/db/queries';
import type { Entry, Example, Inflection } from '@/db/types';
import type { EntryReview } from '@/db/queries';
import { formatDateTime } from '@/lib/dates';
import { RATING_LABELS } from '@/srs/scheduler';
import { useDatabase } from '@/providers/database-provider';
import { useTheme } from '@/hooks/use-theme';

const styles = StyleSheet.create({
  entryImage: {
    width: 140,
    height: 140,
    borderRadius: 12,
    marginVertical: 8,
    alignSelf: 'center',
  },
  removeButton: {
    marginTop: 4,
  },
  imageButtonRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 8,
  },
  input: {
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 16,
    minHeight: 44,
  },
});

const RESPONSE_LABELS: Record<string, string> = {
  know: 'Know',
  dont_know: "Don't know",
  no_idea: 'No idea',
  vague_idea: 'Vague idea',
  knew_confirm: 'Knew it',
};

function formatSecs(durationMs?: number): string {
  if (durationMs == null) return '—';
  return `${(durationMs / 1000).toFixed(1)}s`;
}

function ratingLabel(rating: number): string {
  return RATING_LABELS.find((r) => r.rating === rating)?.label ?? `#${rating}`;
}

export default function EntryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { revision, refresh } = useDatabase();
  const [entry, setEntry] = useState<Entry | null>(null);
  const [forms, setForms] = useState<Inflection[]>([]);
  const [examples, setExamples] = useState<Example[]>([]);
  const [reviews, setReviews] = useState<EntryReview[]>([]);
  const [busy, setBusy] = useState(false);
  const [imageUrlInput, setImageUrlInput] = useState('');
  const [imageBusy, setImageBusy] = useState(false);
  const ai = getAiStatus();
  const theme = useTheme();

  useFocusEffect(
    useCallback(() => {
      if (!id) return;
      let cancelled = false;
      Promise.all([getEntry(id), listInflections(id), listExamples(id), listReviewsForEntry(id)]).then(
        ([nextEntry, nextForms, nextExamples, nextReviews]) => {
          if (cancelled) return;
          setEntry(nextEntry);
          setForms(nextForms);
          setExamples(nextExamples);
          setReviews(nextReviews);
        },
      );
      return () => {
        cancelled = true;
      };
    }, [id, revision]),
  );

  async function onGenerate() {
    if (!entry) return;
    setBusy(true);
    try {
      const knownLemmas = await listKnownLemmas();
      const generated = await generateExamplePhrases({
        lemma: entry.lemma,
        gloss: entry.gloss,
        knownLemmas,
      });
      for (const item of generated) {
        await addExample({
          entryId: entry.id,
          text: item.text,
          translation: item.translation,
          source: ai.available ? 'ai' : 'ai',
        });
      }
      refresh();
    } catch (error) {
      Alert.alert('Could not generate examples', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function onResetDueDate() {
    if (!entry) return;
    Alert.alert(
      'Reset review schedule?',
      'This will make the card due for review immediately.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          onPress: async () => {
            try {
              const db = (await import('@/db/client')).getDb();
              const card = await db.getFirstAsync<{ id: string }>(
                'SELECT id FROM cards WHERE entry_id = ?',
                entry.id,
              );
              if (card) {
                await resetCardDueDate(card.id);
                refresh();
              }
            } catch (error) {
              Alert.alert('Error', error instanceof Error ? error.message : String(error));
            }
          },
        },
      ],
    );
  }

  async function onSetImageUrl() {
    if (!entry) return;
    const url = imageUrlInput.trim();
    setImageBusy(true);
    try {
      await setEntryImageUrl(entry.id, url || null);
      setImageUrlInput('');
      refresh();
    } catch (error) {
      Alert.alert('Could not set image', error instanceof Error ? error.message : String(error));
    } finally {
      setImageBusy(false);
    }
  }

  async function onPickImageFromGallery() {
    if (!entry) return;
    // Request permission on first use.
    const perm = await ImagePicker.getMediaLibraryPermissionsAsync();
    if (perm.granted !== true) {
      const requested = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (requested.granted !== true) {
        Alert.alert('Permission needed', 'Allow photo library access to pick an image.');
        return;
      }
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.8,
    });
    if (result.canceled || !result.assets[0]) return;
    setImageBusy(true);
    try {
      await setEntryImageUrl(entry.id, result.assets[0].uri);
      refresh();
    } catch (error) {
      Alert.alert('Could not set image', error instanceof Error ? error.message : String(error));
    } finally {
      setImageBusy(false);
    }
  }

  async function onRemoveImage() {
    if (!entry) return;
    setImageBusy(true);
    try {
      await setEntryImageUrl(entry.id, null);
      refresh();
    } catch (error) {
      Alert.alert('Could not remove image', error instanceof Error ? error.message : String(error));
    } finally {
      setImageBusy(false);
    }
  }

  return (
    <Screen>
      <ThemedText type="subtitle">{entry?.lemma ?? 'Word'}</ThemedText>
      <ThemedText>{entry?.gloss}</ThemedText>
      {entry?.pos ? (
        <ThemedText type="small" themeColor="textSecondary">
          {entry.pos}
          {entry.notes ? ` · ${entry.notes}` : ''}
        </ThemedText>
      ) : null}

      <CardBlock>
        <ThemedText type="smallBold">Known forms</ThemedText>
        {forms.length ? (
          forms.map((form) => (
            <ThemedText key={form.id} type="small" themeColor="textSecondary">
              {form.form}
              {form.tags ? ` · ${form.tags}` : ''}
            </ThemedText>
          ))
        ) : (
          <ThemedText type="small" themeColor="textSecondary">
            No inflections stored yet.
          </ThemedText>
        )}
      </CardBlock>

      <CardBlock>
        <ThemedText type="smallBold">Examples</ThemedText>
        {examples.length ? (
          examples.map((example) => (
            <ThemedText key={example.id} type="small" themeColor="textSecondary">
              {example.text}
              {example.translation ? ` — ${example.translation}` : ''}
            </ThemedText>
          ))
        ) : (
          <ThemedText type="small" themeColor="textSecondary">
            No example phrases yet.
          </ThemedText>
        )}
      </CardBlock>

      <CardBlock>
        <ThemedText type="smallBold">Word image</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Show a picture for this word on the meaning face during review and in the
          recall drill. Paste a web link or pick an image from your gallery.
        </ThemedText>
        {entry?.image_url && (
          <>
            <ExpoImage
              style={styles.entryImage}
              source={{ uri: entry.image_url }}
              resizeMode="contain"
            />
            <UiButton
              label="Remove image"
              variant="secondary"
              onPress={onRemoveImage}
              disabled={imageBusy}
              style={styles.removeButton}
            />
          </>
        )}
        <TextInput
          value={imageUrlInput}
          onChangeText={setImageUrlInput}
          placeholder="Paste image URL (https://…)"
          placeholderTextColor={theme.textSecondary}
          autoCapitalize="none"
          style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
        />
        <View style={styles.imageButtonRow}>
          <UiButton
            label={imageBusy ? 'Saving…' : 'Set image URL'}
            onPress={onSetImageUrl}
            disabled={imageBusy || !entry}
            variant="secondary"
          />
          <UiButton
            label="Pick from gallery"
            onPress={onPickImageFromGallery}
            disabled={imageBusy || !entry}
            variant="secondary"
          />
        </View>
      </CardBlock>

      <CardBlock>
        <ThemedText type="smallBold">Review history</ThemedText>
        {reviews.length ? (
          reviews.map((review) => {
            const durations = review.faces.map((f) => f.duration_ms).filter((d) => d != null);
            const total = durations.length
              ? ` · ${formatSecs(durations.reduce((a, b) => (a ?? 0) + (b ?? 0), 0))} total`
              : '';
            return (
              <ThemedText key={review.id} type="small" themeColor="textSecondary">
                {ratingLabel(review.rating)} · {formatDateTime(review.reviewed_at)}
                {total}
                {review.faces.length
                  ? ` · ${review.faces.map((f) => `${f.face}:${RESPONSE_LABELS[f.response] ?? f.response} ${formatSecs(f.duration_ms)}`).join(' → ')}`
                  : ''}
              </ThemedText>
            );
          })
        ) : (
          <ThemedText type="small" themeColor="textSecondary">
            No reviews yet.
          </ThemedText>
        )}
      </CardBlock>

      <UiButton
        label={ai.available ? 'Generate with on-device Qwen' : 'Generate placeholder examples'}
        onPress={onGenerate}
        disabled={busy || !entry}
      />
      <UiButton
        label="Reset review schedule (make due now)"
        variant="secondary"
        onPress={onResetDueDate}
        disabled={!entry}
      />
      <ThemedText type="small" themeColor="textSecondary">
        {ai.reason}
      </ThemedText>
    </Screen>
  );
}
