import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MaterialUpload } from '../components/curriculum/MaterialUpload';
import { ToastContext } from '../hooks/ToastContext';
import { endpoints, type Course } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    courses: { list: vi.fn(), get: vi.fn(), update: vi.fn() },
    materials: { upload: vi.fn() },
  },
}));

const list = vi.mocked(endpoints.courses.list);
const get = vi.mocked(endpoints.courses.get);
const update = vi.mocked(endpoints.courses.update);

const course = (over: Partial<Course>) =>
  ({
    id: 7,
    title: 'R4b course B',
    description: 'desc B',
    curriculum_subject_id: null,
    user_id: 1,
    ...over,
  }) as unknown as Course;

const SUBJECT_ID = 6;
const selectLabel = 'Link to my course (optional)';

const renderUpload = (toast = vi.fn()) =>
  render(
    <ToastContext.Provider value={{ toasts: [], toast, dismiss: () => {} }}>
      <MaterialUpload unitId={22} subjectId={SUBJECT_ID} onUploaded={() => {}} />
    </ToastContext.Provider>,
  );

describe('MaterialUpload course link', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('C: unlink after link in the same mount sends the unlink PUT and shows the toast', async () => {
    const toast = vi.fn();
    const courseA = course({ id: 6, title: 'R4b course A' });
    const courseB = course({ id: 7 });
    const courseBLinked = course({ id: 7, curriculum_subject_id: SUBJECT_ID });
    list
      .mockResolvedValueOnce([courseA, courseB]) // mount snapshot
      .mockResolvedValueOnce([courseA, courseBLinked]) // refresh after the link
      .mockResolvedValueOnce([courseA, courseB]); // refresh after the unlink
    get.mockResolvedValueOnce(courseB).mockResolvedValueOnce(courseBLinked);
    update.mockResolvedValue(courseB);

    renderUpload(toast);
    const select = await screen.findByLabelText(selectLabel);

    fireEvent.change(select, { target: { value: '7' } });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Linked to course', 'success'));
    // The select is disabled until the link request settles; wait for it like a user would.
    await waitFor(() => expect(select).toBeEnabled());

    fireEvent.change(select, { target: { value: '' } });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Unlinked from course', 'success'));

    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenNthCalledWith(
      2,
      7,
      expect.objectContaining({ curriculum_subject_id: null }),
    );
  });

  it('D: the link PUT carries the fresh title and description, not the mount-time copy', async () => {
    const toast = vi.fn();
    const stale = course({ id: 7, title: 'R4b course B', description: 'desc B' });
    const fresh = course({ id: 7, title: 'R4b course B EDITED', description: 'desc B EDITED' });
    list.mockResolvedValueOnce([stale]).mockResolvedValue([{ ...fresh, curriculum_subject_id: SUBJECT_ID }]);
    get.mockResolvedValue(fresh);
    update.mockResolvedValue(fresh);

    renderUpload(toast);
    fireEvent.change(await screen.findByLabelText(selectLabel), { target: { value: '7' } });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Linked to course', 'success'));

    expect(get).toHaveBeenCalledWith(7);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        title: 'R4b course B EDITED',
        description: 'desc B EDITED',
        curriculum_subject_id: SUBJECT_ID,
      }),
    );
  });
});
