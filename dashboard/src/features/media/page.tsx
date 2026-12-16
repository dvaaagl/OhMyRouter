import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AudioLines, Braces, Image, Images, Mic } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Card, CardHeader } from "../../components/ui/card";
import { Input, Label } from "../../components/ui/input";
import { StatePanel } from "../../components/ui/state";
import { api, apiGet } from "../../lib/api";
import { getErrorMessage } from "../../lib/helpers.js";
import { toast } from "../../lib/toast";

type Kind = "embeddings" | "images" | "speech" | "transcription";
type Settings = Record<Kind, { enabled: boolean; minTokens: number }>;

const ENDPOINTS: readonly { kind: Kind; title: string; path: string; note: string; icon: typeof Image }[] = [
  { kind: "images", title: "Image generation", path: "/v1/images/generations", note: "Creates pictures from text.", icon: Image },
  { kind: "embeddings", title: "Embeddings", path: "/v1/embeddings", note: "Turns text into vectors for search.", icon: Braces },
  { kind: "speech", title: "Text to speech", path: "/v1/audio/speech", note: "Reads text aloud and returns an audio file.", icon: AudioLines },
  { kind: "transcription", title: "Speech to text", path: "/v1/audio/transcriptions", note: "Turns an uploaded audio file of at most 25 MB into text.", icon: Mic },
];
const QUERY_KEY = ["media-endpoints"];

/** Turns image, audio and embedding endpoints on and sets their smallest charge. */
export function MediaPage() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: () => apiGet<Settings>("/media-endpoints"), refetchOnWindowFocus: false });
  const [draft, setDraft] = useState<Settings | null>(null);
  useEffect(() => {
    if (query.data !== undefined) setDraft(query.data);
  }, [query.data]);
  const save = useMutation({
    mutationFn: (settings: Settings) => api<Settings>("/media-endpoints", { method: "PUT", body: JSON.stringify(settings) }),
    onSuccess: (saved) => {
      toast.success("Media endpoints saved");
      queryClient.setQueryData(QUERY_KEY, saved);
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  if (query.isError) return <StatePanel kind="error" title="Media endpoints could not be loaded" description={getErrorMessage(query.error)} action={<Button variant="secondary" onClick={() => void query.refetch()}>Retry</Button>} />;
  if (draft === null) return <StatePanel kind="loading" title="Loading media endpoints" />;
  const dirty = JSON.stringify(draft) !== JSON.stringify(query.data);

  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); save.mutate(draft); }}>
      <Card>
        <CardHeader title="Media" sub="Image, audio and embedding endpoints for OpenAI-compatible custom providers." icon={Images}>
          <Button type="submit" size="sm" disabled={!dirty || save.isPending}>{save.isPending ? "Saving…" : "Save changes"}</Button>
        </CardHeader>
        <p className="px-4 pb-4 text-xs text-[var(--text-2)]">Customers call these with their normal API key and a model your provider offers for that job. Limits, bans and model access apply as for chat. Each call charges the tokens the provider reports, or the minimum below if that is higher.</p>
      </Card>
      <div className="grid gap-4 md:grid-cols-2">
        {ENDPOINTS.map(({ kind, title, path, note, icon }) => (
          <Card key={kind}>
            <CardHeader title={title} sub={path} icon={icon} />
            <div className="space-y-3 px-4 pb-4">
              <p className="text-xs text-[var(--text-2)]">{note}</p>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft[kind].enabled} onChange={(event) => setDraft({ ...draft, [kind]: { ...draft[kind], enabled: event.target.checked } })} /> Customers can use this</label>
              <div><Label htmlFor={`media-${kind}`}>Minimum tokens per call</Label><Input id={`media-${kind}`} type="number" required min={0} max={10_000_000} step={1} value={draft[kind].minTokens} onChange={(event) => setDraft({ ...draft, [kind]: { ...draft[kind], minTokens: Number(event.target.value) } })} /></div>
            </div>
          </Card>
        ))}
      </div>
    </form>
  );
}
