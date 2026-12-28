import { useState, type FormEvent } from 'react';
import { PageState } from '../../app/PageState';
import { toApiError } from '../../data/errors';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { Badge, Button, Checkbox, Dialog, Field, Input, Select, Skeleton, useConfirm } from '../../design/ui';
import { CircleAlert, CircleCheck, Plus } from '../../design/icons';
import { endpoints } from '../../services/api';
import type { AIProviderConfig, AIProviderTestResult, AIProviderType, AIProvidersResponse } from '../../services/api';
import { SettingsSection } from './SettingsUi';

/**
 * AI Provider Settings (local-first, single-user).
 *
 * Lets the user manage a registry of AI providers — Ollama / LM Studio / custom OpenAI-compatible
 * endpoints on their own machine, plus OpenAI, Anthropic, Google and any custom URL — without
 * touching source code. API keys are stored server-side in a git-ignored JSON file and are
 * write-only (the API never returns the raw key, only a preview).
 */

const PROVIDER_TYPES: { value: AIProviderType; label: string }[] = [
  { value: 'custom', label: 'Custom (OpenAI-compatible)' },
  { value: 'ollama', label: 'Ollama (local)' },
  { value: 'lmstudio', label: 'LM Studio (local)' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'google', label: 'Google Gemini' },
];

// Mirrors backend DEFAULT_BASE_URLS (prefill convenience only — always editable).
const DEFAULT_BASE_URLS: Record<AIProviderType, string> = {
  custom: 'http://localhost:11434/v1',
  openai: 'https://api.openai.com/v1',
  ollama: 'http://localhost:11434/v1',
  lmstudio: 'http://localhost:1234/v1',
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com',
};

const typeLabel = (t: AIProviderType): string => PROVIDER_TYPES.find((p) => p.value === t)?.label ?? t;

interface DraftForm {
  name: string;
  provider_type: AIProviderType;
  base_url: string;
  api_key: string;
  model: string;
  enabled: boolean;
  is_default: boolean;
}

const EMPTY_DRAFT: DraftForm = { name: '', provider_type: 'custom', base_url: DEFAULT_BASE_URLS.custom, api_key: '', model: '', enabled: true, is_default: false };

const PROVIDERS_KEY = ['ai', 'providers'];
// The model list, the active-provider badge and the override picker all follow the registry.
const AFTER_CHANGE = [PROVIDERS_KEY, ['ai', 'health'], ['ai', 'models']];

function ProviderDialog({ editing, onClose }: { editing: AIProviderConfig | null; onClose: () => void }) {
  const [draft, setDraft] = useState<DraftForm>(() =>
    editing
      ? { name: editing.name, provider_type: editing.provider_type, base_url: editing.base_url, api_key: '', model: editing.model ?? '', enabled: editing.enabled, is_default: editing.is_default }
      : EMPTY_DRAFT,
  );
  const [tried, setTried] = useState(false);
  const save = useMutation(
    (d: DraftForm) => {
      const body = { name: d.name.trim(), provider_type: d.provider_type, base_url: d.base_url.trim(), api_key: d.api_key || null, model: d.model.trim() || null, enabled: d.enabled, is_default: d.is_default };
      return editing ? endpoints.ai.providers.update(editing.id, body) : endpoints.ai.providers.create(body);
    },
    { invalidate: AFTER_CHANGE, success: (p) => `Provider “${p.name}” ${editing ? 'updated' : 'added'}`, error: "Couldn't save the provider" },
  );

  const nameError = tried && !draft.name.trim() ? 'Give this provider a name.' : undefined;
  const urlError = tried && !draft.base_url.trim() ? 'Enter a base URL, for example http://localhost:11434/v1.' : undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!draft.name.trim() || !draft.base_url.trim()) return;
    const res = await save.mutate(draft);
    if (res.ok) onClose();
  };
  const changeType = (t: AIProviderType) =>
    // Prefill the default base URL only when adding; never clobber an edit.
    setDraft((d) => ({ ...d, provider_type: t, base_url: editing ? d.base_url : DEFAULT_BASE_URLS[t] }));
  const models = editing?.models ?? [];

  return (
    <Dialog
      open
      title={editing ? `Edit ${editing.name}` : 'Add AI provider'}
      description="Local servers (Ollama, LM Studio) need no key. Keys are stored on this machine and never sent back to the browser."
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" type="submit" form="ai-provider-form" loading={save.isPending}>Save provider</Button>
        </>
      }
    >
      <form id="ai-provider-form" className="st-form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Name" required error={nameError}>
          <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="My local model" autoFocus />
        </Field>
        <Field label="Provider type">
          <Select value={draft.provider_type} onChange={(e) => changeType(e.target.value as AIProviderType)}>
            {PROVIDER_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </Select>
        </Field>
        <Field label="Base URL" required error={urlError}>
          <Input value={draft.base_url} onChange={(e) => setDraft({ ...draft, base_url: e.target.value })} placeholder="http://localhost:11434/v1" spellCheck={false} />
        </Field>
        <Field label="API key" help={editing?.has_api_key ? `Stored key: ${editing.api_key_preview}. Leave blank to keep it.` : 'Optional for local servers.'}>
          <Input type="password" value={draft.api_key} onChange={(e) => setDraft({ ...draft, api_key: e.target.value })} autoComplete="off" placeholder={editing ? 'Leave blank to keep the existing key' : 'sk-…'} />
        </Field>
        <Field label="Model">
          <Input value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} placeholder={models[0] ?? 'e.g. llama3, gpt-4o, claude-sonnet'} list="ai-provider-models" spellCheck={false} />
        </Field>
        <datalist id="ai-provider-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
        <div className="st-checks">
          <Checkbox label="Enabled" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
          <Checkbox label="Use as default" checked={draft.is_default} onChange={(e) => setDraft({ ...draft, is_default: e.target.checked })} />
        </div>
      </form>
    </Dialog>
  );
}

export default function AIProviderSettings() {
  const confirm = useConfirm();
  const request = useRequest<AIProvidersResponse>(PROVIDERS_KEY, () => endpoints.ai.providers.list());
  const [dialog, setDialog] = useState<{ editing: AIProviderConfig | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ id: string; result: AIProviderTestResult } | null>(null);

  const setDefault = useMutation((id: string) => endpoints.ai.providers.setDefault(id), { invalidate: AFTER_CHANGE, success: 'Default provider updated', error: "Couldn't set the default provider" });
  const toggle = useMutation((p: AIProviderConfig) => endpoints.ai.providers.update(p.id, { enabled: !p.enabled }), {
    invalidate: AFTER_CHANGE,
    success: (_r, p) => `${p.name} ${p.enabled ? 'disabled' : 'enabled'}`,
    error: "Couldn't update the provider",
  });
  const refresh = useMutation((id: string) => endpoints.ai.providers.refreshModels(id), {
    invalidate: AFTER_CHANGE,
    success: (r) => (r.models?.length ? `Model list refreshed: ${r.models.length} models` : 'Refreshed, but the provider returned no models'),
    error: "Couldn't fetch the model list",
  });
  const remove = useMutation((id: string) => endpoints.ai.providers.remove(id), { invalidate: AFTER_CHANGE, success: 'Provider removed', error: "Couldn't remove the provider" });

  const run = async (id: string, fn: () => Promise<unknown>) => {
    setBusyId(id);
    await fn();
    setBusyId(null);
  };

  const test = async (p: AIProviderConfig) => {
    setTestingId(p.id);
    setTestResult(null);
    try {
      const result = await endpoints.ai.providers.test(p.id);
      setTestResult({ id: p.id, result });
      // A successful test can discover models: keep the picker fresh.
      if (result.ok && result.models?.length) request.reload();
    } catch (e) {
      setTestResult({ id: p.id, result: { ok: false, message: toApiError(e).userMessage } });
    } finally {
      setTestingId(null);
    }
  };

  const onRemove = async (p: AIProviderConfig) => {
    const ok = await confirm({
      title: `Remove “${p.name}”?`,
      message: p.has_api_key ? 'Its stored API key is deleted too. This cannot be undone.' : 'The provider is removed from the registry. This cannot be undone.',
      confirmLabel: 'Remove provider',
      tone: 'danger',
    });
    if (ok) await run(p.id, () => remove.mutate(p.id));
  };

  const count = request.data?.providers.length ?? 0;
  const openAdd = () => setDialog({ editing: null });

  return (
    <SettingsSection
      title="AI providers"
      description="Point Cortex at any model: local (Ollama, LM Studio, a custom URL on your machine) or cloud (OpenAI, Anthropic, Google). The default provider serves every AI feature."
      badges={request.status === 'ready' ? <Badge tone={count > 0 ? 'success' : 'neutral'}>{count > 0 ? `${count} configured` : 'None configured'}</Badge> : undefined}
      actions={count > 0 ? <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={openAdd}>Add provider</Button> : undefined}
    >
      <PageState
        request={request}
        what="AI providers"
        isEmpty={(d) => d.providers.length === 0}
        skeleton={<div className="st-providers"><Skeleton height="5rem" /><Skeleton height="5rem" /></div>}
        empty={{
          title: 'No providers configured yet',
          description: 'Add one to use a model other than the offline fallbacks: try Ollama (http://localhost:11434/v1) or any OpenAI-compatible endpoint.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={openAdd}>Add provider</Button>,
        }}
      >
        {(data) => (
          <div className="st-providers">
            {data.providers.map((p) => (
              <article key={p.id} className={`st-provider${p.is_default ? ' is-default' : ''}`} aria-label={p.name}>
                <div className="st-provider-head">
                  <div className="st-provider-title">
                    <h3 className="st-provider-name">{p.name}</h3>
                    <Badge tone={p.is_local ? 'info' : 'neutral'}>{p.is_local ? 'Local' : 'Cloud'}</Badge>
                    {p.is_default && <Badge tone="success">Default</Badge>}
                    {!p.enabled && <Badge tone="warning">Disabled</Badge>}
                  </div>
                  <div className="st-provider-actions">
                    <Button size="sm" variant="ghost" onClick={() => void run(p.id, () => setDefault.mutate(p.id))} disabled={busyId === p.id || p.is_default} title="Use this provider for all AI features">Set default</Button>
                    <Button size="sm" variant="ghost" onClick={() => void test(p)} loading={testingId === p.id} aria-label={`Test connection to ${p.name}`}>Test connection</Button>
                    <Button size="sm" variant="ghost" onClick={() => void run(p.id, () => refresh.mutate(p.id))} disabled={busyId === p.id} title="Fetch the current model list">Refresh models</Button>
                    <Button size="sm" variant="ghost" onClick={() => void run(p.id, () => toggle.mutate(p))} disabled={busyId === p.id}>{p.enabled ? 'Disable' : 'Enable'}</Button>
                    <Button size="sm" variant="ghost" onClick={() => setDialog({ editing: p })} aria-label={`Edit ${p.name}`}>Edit</Button>
                    <Button size="sm" variant="ghost" onClick={() => void onRemove(p)} disabled={busyId === p.id} aria-label={`Remove ${p.name}`}>Remove</Button>
                  </div>
                </div>
                <p className="st-provider-meta">
                  {typeLabel(p.provider_type)} · {p.base_url || 'no base URL'}
                  {p.model ? ` · model: ${p.model}` : ''}
                  {p.has_api_key ? ` · key: ${p.api_key_preview}` : ' · no API key'}
                </p>
                {testResult?.id === p.id && (
                  <div className={`st-result ${testResult.result.ok ? 'is-ok' : 'is-fail'}`} role="status">
                    {testResult.result.ok ? <CircleCheck size={16} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />}
                    <span>
                      <strong>{testResult.result.ok ? 'Connected.' : 'Connection failed.'}</strong> {testResult.result.message}
                      {testResult.result.latency_ms != null ? ` (${testResult.result.latency_ms} ms)` : ''}
                      {testResult.result.models && testResult.result.models.length > 0
                        ? ` — ${testResult.result.models.length} models: ${testResult.result.models.slice(0, 4).join(', ')}${testResult.result.models.length > 4 ? '…' : ''}`
                        : ''}
                    </span>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </PageState>
      {dialog && <ProviderDialog editing={dialog.editing} onClose={() => setDialog(null)} />}
    </SettingsSection>
  );
}
