import { useEffect, useState } from 'react';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { Badge, Button, Skeleton } from '../../design/ui';
import { endpoints, profileApi } from '../../services/api';
import type { AIClientModels, AIHealth } from '../../services/api';
import AIProviderSettings from './AIProviderSettings';
import ModelPicker from './ModelPicker';
import { SaveBar, SettingsRow, SettingsSection } from './SettingsUi';

const AI_MODEL_KEY = 'slos-ai-model';

/** Active AI status and the model override (staged until saved, stored on the server profile and in localStorage). */
function ModelSection() {
  const health = useRequest<AIHealth>(['ai', 'health'], () => endpoints.ai.health(), { retry: false });
  const models = useRequest<AIClientModels>(['ai', 'models'], () => endpoints.ai.models());
  const prefs = useRequest(['profile', 'prefs'], () => profileApi.getPrefs(), { retry: false });

  const [saved, setSaved] = useState<string>(() => localStorage.getItem(AI_MODEL_KEY) ?? '');
  const [draft, setDraft] = useState<string>(saved);

  // Defect #96 fix: the server-persisted model preference wins over localStorage once it loads.
  useEffect(() => {
    const serverModel = typeof prefs.data?.prefs?.ai_model === 'string' ? prefs.data.prefs.ai_model : '';
    if (serverModel) {
      localStorage.setItem(AI_MODEL_KEY, serverModel);
      setSaved(serverModel);
      setDraft(serverModel);
    }
  }, [prefs.data]);

  const save = useMutation((model: string) => profileApi.updatePrefs({ ai_model: model }), {
    success: (_r, model) => (model ? 'Model preference saved' : 'Model reset to the backend default'),
    error: "Couldn't save the model preference",
  });
  const commit = async (model: string) => {
    const res = await save.mutate(model);
    if (!res.ok) return;
    if (model) localStorage.setItem(AI_MODEL_KEY, model);
    else localStorage.removeItem(AI_MODEL_KEY);
    setSaved(model);
    setDraft(model);
  };

  const h = health.data;
  const statusBadge = health.status === 'loading'
    ? <Skeleton width="9rem" height="1.25rem" />
    : h?.available
      ? <Badge tone="success">{`AI enabled · ${h.model ?? h.active_provider?.model ?? 'default model'}${h.active_provider ? ` via ${h.active_provider.name}` : ''}`}</Badge>
      : <Badge tone="neutral">AI offline — using deterministic fallbacks</Badge>;

  return (
    <SettingsSection
      title="Model"
      description="Every AI feature falls back to a deterministic local generator when the provider is unreachable, so the app always works offline."
      badges={statusBadge}
    >
      <PageState
        request={models}
        what="AI models"
        isEmpty={(d) => d.models.length === 0}
        skeleton={<Skeleton height="2.5rem" />}
        empty={{ title: 'No models available', description: 'Add a provider above, or use Refresh models on an existing one.' }}
      >
        {(data) => (
          <>
            <SettingsRow
              label="Model override"
              description={`${data.models.length} models. Open the list or type to search; leave on default to use the provider's own model.${h?.available && h.mode ? ` Mode: ${h.mode}.` : ''}`}
            >
              <ModelPicker
                models={data.models}
                value={draft}
                defaultModel={h?.model ?? null}
                placeholder={`Search ${data.models.length} models… (e.g. auto/best-free)`}
                onSelect={setDraft}
              />
              {saved && draft === saved && (
                <Button size="sm" variant="ghost" onClick={() => void commit('')} loading={save.isPending} title="Reset to the backend default model">Reset to default</Button>
              )}
            </SettingsRow>
            <SaveBar dirty={draft !== saved} saving={save.isPending} onSave={() => void commit(draft)} onDiscard={() => setDraft(saved)} saveLabel="Save model" message="The model change is not saved yet" />
          </>
        )}
      </PageState>
    </SettingsSection>
  );
}

/** Settings › AI providers (header-less tab content). */
export function AIPanel() {
  return (
    <div className="st-col">
      <AIProviderSettings />
      <ModelSection />
    </div>
  );
}
