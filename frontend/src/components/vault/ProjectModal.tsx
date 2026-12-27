import { useState } from 'react';
import { Button, DateInput, Dialog, Field, Input, Select, Textarea } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useProfile } from '../../hooks/useProfile';
import { endpoints, type Project } from '../../services/api';
import { STATUSES } from '../taskmanager/taskUtils';
import '../taskmanager/tasks.css';

interface ProjectModalProps {
  /** Existing project when editing (pre-fills the form). */
  project?: Project | null;
  onClose: () => void;
  onSaved: () => void;
}

/** Add/edit project: name, description, status, deadline. Built on the design Dialog. */
export const ProjectModal = ({ project, onClose, onSaved }: ProjectModalProps) => {
  const { profile } = useProfile();
  const [name, setName] = useState(project?.name ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const [status, setStatus] = useState(project?.status ?? 'Not started');
  const [deadline, setDeadline] = useState(project?.deadline ?? '');
  const [showError, setShowError] = useState(false);

  const save = useMutation(
    (body: Partial<Project>) => (project
      ? endpoints.projects.update(project.id, { name: body.name, description: body.description, status: body.status, deadline: body.deadline, user_id: body.user_id })
      : endpoints.projects.create({ name: body.name, description: body.description, status: body.status, deadline: body.deadline, user_id: body.user_id })),
    { invalidate: [['projects'], ['tasks']], success: project ? 'Project updated' : 'Project created', error: "Couldn't save the project" },
  );

  const submit = async () => {
    if (save.isPending) return;
    if (!name.trim()) {
      setShowError(true);
      return;
    }
    const res = await save.mutate({
      name: name.trim(),
      description: description.trim() || null,
      status,
      deadline: deadline || null,
      // Keep the owner on edit; on create use the profile's id (1 only until the profile has loaded).
      user_id: project?.user_id ?? profile?.id ?? 1,
    });
    if (res.ok) onSaved();
  };

  return (
    <Dialog
      open
      title={project ? 'Edit Project' : 'Add New Project'}
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>{project ? 'Save Changes' : 'Create'}</Button>
        </>
      }
    >
      <form className="tk-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <Field label="Project name" error={showError && !name.trim() ? 'Enter a name for the project.' : undefined}>
          <Input aria-required="true" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Description">
          <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="tk-form-grid">
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              {STATUSES.map((s) => <option key={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Deadline">
            <DateInput value={deadline} onChange={(e) => setDeadline(e.target.value)} />
          </Field>
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
