<script lang="ts">
	import { trapFocus } from '$lib/shared/actions/focusTrap';
	import { describeError } from '$lib/shared/utils/errors';
	import { isMockMode } from '$lib/api/client';
	import { EXCUSE_REASON_MIN_LENGTH, quickExcuseByIds } from '$lib/features/excuse/service';
	import { uploadAttachments, validateAttachmentFiles } from '$lib/features/excuse/attachments';
	import { listSessions } from '$lib/features/session/service';
	import { listOfferingStudents } from '$lib/features/professor/service';
	import {
		initProfessorCourses,
		professorState
	} from '$lib/features/professor/store.svelte';
	import type { AdminRosterItem } from '$lib/shared/types/admin';
	import type { ExcuseOriginalStatus } from '$lib/shared/types/excuse';

	// Quick-excuse modal (Path A). Owns the student/course/session cascade,
	// roster and enrolled-course lookups, and staged attachment uploads. The
	// page only opens it and reacts to `oncreated`.

	interface DirectoryEntry {
		courseCode: string;
		courseName: string;
		section: string;
		offeringId: number;
	}

	interface Props {
		open: boolean;
		directory: DirectoryEntry[];
		courseOptions: string[];
		oncreated: (studentName: string) => void;
	}

	let { open = $bindable(false), directory, courseOptions, oncreated }: Props = $props();

	const originalOptions: ExcuseOriginalStatus[] = ['absent', 'late', 'rejected'];

	// Searchable student selection (replaces manual number/name entry).
	let quickStudentSearch = $state('');
	let quickSelectedStudent = $state<AdminRosterItem | null>(null);
	let quickEnrolledCourseCodes = $state<string[]>([]);
	let quickEnrolledLoading = $state(false);
	let quickEnrolledError = $state<string | null>(null);
	let quickRoster = $state<AdminRosterItem[]>([]);
	let quickRosterLoading = $state(false);
	let quickRosterError = $state<string | null>(null);
	let quickCourse = $state('CS101');
	let quickOriginal = $state<ExcuseOriginalStatus>('absent');
	let quickReason = $state('');
	let quickBusy = $state(false);
	let quickError = $state<string | null>(null);
	let quickFiles = $state<File[]>([]);
	let quickFileErrors = $state<string[]>([]);
	let quickUploading = $state(false);
	let quickUploadStatus = $state('');
	// Object urls already uploaded in a prior attempt — kept across retries
	// so a single failed file never discards the rest.
	let quickStagedUrls = $state<string[]>([]);
	// Real sessions for the quick-excuse picker (warmed when the modal
	// opens). Each carries its offering id so the roster can be loaded for
	// the selected session.
	let quickSessions = $state<Array<{ id: number; code: string; offeringId: number }>>([]);
	let quickSessionId = $state<number | null>(null);

	// Reset on the false→true transition, mirroring openQuick(): course and
	// session persist across opens, the student selection and uploads do not.
	let wasOpen = false;
	$effect.pre(() => {
		if (open === wasOpen) return;
		wasOpen = open;
		if (!open) return;
		quickError = null;
		quickFiles = [];
		quickFileErrors = [];
		quickStagedUrls = [];
		quickUploadStatus = '';
		quickStudentSearch = '';
		quickSelectedStudent = null;
		quickRoster = [];
		quickEnrolledCourseCodes = [];
		quickEnrolledLoading = false;
		quickEnrolledError = null;
		quickRosterError = null;
		// Warm real sessions so the excuse attaches to an actual session id.
		// Each carries its offering id so the roster can be loaded for the
		// selected session (searchable student selector, no manual names).
		void listSessions({ size: 50 })
			.then(({ items }) => {
				if (items.length === 0) return;
				quickSessions = items.map((item) => ({
					id: item.id,
					code: item.sessionCode,
					offeringId: item.offeringId
				}));
				if (quickSessionId === null || !quickSessions.some((s) => s.id === quickSessionId)) {
					quickSessionId = quickSessions[0].id;
				}
			})
			.catch(() => undefined);
	});

	$effect(() => {
		if (!courseOptions.includes(quickCourse)) quickCourse = courseOptions[0] ?? 'CS101';
	});

	// Load the offering roster whenever the selected session changes, so the
	// student selector never offers students outside that offering.
	$effect(() => {
		if (!open || quickSessionId === null) return;
		const session = quickSessions.find((s) => s.id === quickSessionId);
		if (!session) return;
		let cancelled = false;
		quickRosterLoading = true;
		quickRosterError = null;
		quickRoster = [];
		quickSelectedStudent = null;
		void listOfferingStudents(session.offeringId, { size: 100 })
			.then(({ items }) => {
				if (cancelled) return;
				quickRoster = items;
				if (items.length === 1) quickSelectedStudent = items[0];
			})
			.catch(() => {
				if (!cancelled) quickRosterError = 'Could not load students for this session.';
			})
			.finally(() => {
				if (!cancelled) quickRosterLoading = false;
			});
		return () => {
			cancelled = true;
		};
	});

	// Retrieve the selected student's enrolled courses from actual enrollment
	// records (one roster lookup per offering the professor is assigned to).
	// The result drives the grouped course picker (enrolled vs. other).
	$effect(() => {
		const student = quickSelectedStudent;
		if (!open) return;
		if (student === null || student.id === undefined) {
			quickEnrolledCourseCodes = [];
			quickEnrolledLoading = false;
			quickEnrolledError = null;
			return;
		}
		let cancelled = false;
		quickEnrolledLoading = true;
		quickEnrolledError = null;
		void (async () => {
			try {
				if (professorState.courses.length === 0 && !isMockMode()) {
					await initProfessorCourses();
				}
				if (cancelled) return;
				const courseList =
					professorState.courses.length > 0
						? professorState.courses.map((c) => ({
								offeringId: c.offeringId,
								courseCode: c.courseCode
							}))
						: directory.map((c) => ({
								offeringId: c.offeringId,
								courseCode: c.courseCode
							}));
				const offeringIds = [...new Set(courseList.map((c) => c.offeringId))];
				const enrolled = new Set<string>();
				await Promise.all(
					offeringIds.map(async (offeringId) => {
						try {
							const { items } = await listOfferingStudents(offeringId, { size: 100 });
							if (
								items.some(
									(row) => row.id === student.id || row.studentId === student.studentId
								)
							) {
								const course = courseList.find((c) => c.offeringId === offeringId);
								if (course) enrolled.add(course.courseCode);
							}
						} catch {
							// Ignore per-offering failures; other offerings still resolve.
						}
					})
				);
				if (cancelled) return;
				const sorted = [...enrolled].sort();
				quickEnrolledCourseCodes = sorted;
				if (sorted.length > 0) {
					quickCourse = sorted[0];
				}
			} catch {
				if (!cancelled) quickEnrolledError = 'Could not load enrolled courses for this student.';
			} finally {
				if (!cancelled) quickEnrolledLoading = false;
			}
		})();
		return () => {
			cancelled = true;
		};
	});

	const quickCourseOfferingIds = $derived(
		new Set(
			(professorState.courses.length > 0
				? professorState.courses
				: directory.map((c) => ({ offeringId: c.offeringId, courseCode: c.courseCode }))
			)
				.filter((c) => c.courseCode === quickCourse)
				.map((c) => c.offeringId)
		)
	);
	const quickVisibleSessions = $derived(
		quickSessions.filter((s) =>
			quickCourseOfferingIds.size === 0 ? true : quickCourseOfferingIds.has(s.offeringId)
		)
	);

	$effect(() => {
		const sessions = quickVisibleSessions;
		if (sessions.length === 0) return;
		if (!sessions.some((s) => s.id === quickSessionId)) {
			quickSessionId = sessions[0].id;
		}
	});

	const closeQuick = () => {
		if (quickBusy) return;
		open = false;
		quickError = null;
	};

	const onQuickFiles = (list: FileList | null) => {
		if (!list) return;
		const { valid, errors } = validateAttachmentFiles([...quickFiles, ...Array.from(list)]);
		quickFiles = valid;
		quickFileErrors = errors;
	};

	const doQuickExcuse = async () => {
		if (quickBusy) return;
		quickBusy = true;
		quickError = null;
		try {
			const offering = directory.find((c) => c.courseCode === quickCourse);
			const picked = quickSessions.find((s) => s.id === quickSessionId) ?? null;
			if (quickSelectedStudent === null || quickSelectedStudent.id === undefined) {
				throw new Error('Select a student before submitting.');
			}
			// Files upload first via the D24 presigned flow; their object urls
			// ride along so the created row mirrors them (Path B). Reason-only
			// stays Path A. Partial failures keep prior successes staged and
			// leave only failed files for retry.
			let attachmentUrls = [...quickStagedUrls];
			if (quickFiles.length > 0) {
				quickUploading = true;
				quickUploadStatus = '';
				try {
					const result = await uploadAttachments(quickFiles, {
						onProgress: (done, total) => {
							quickUploadStatus = `Uploading evidence ${done}/${total}…`;
						}
					});
					attachmentUrls = [...attachmentUrls, ...result.ok];
					if (result.failed.length > 0) {
						quickStagedUrls = attachmentUrls;
						quickFiles = result.failed.map((f) => f.file);
						quickFileErrors = result.failed.map((f) => f.message);
						quickError =
							'Some files failed to upload — retry or remove them. Already-uploaded files are kept.';
						return;
					}
					quickFiles = [];
					quickFileErrors = [];
				} finally {
					quickUploading = false;
					quickUploadStatus = '';
				}
			}
			await quickExcuseByIds(
				picked?.id ?? offering?.offeringId ?? 1,
				quickSelectedStudent.id as number,
				quickReason,
				attachmentUrls,
				{
					studentNumber: quickSelectedStudent.studentId,
					studentName: quickSelectedStudent.name,
					section: quickSelectedStudent.section ?? undefined
				}
			);
			const selectedName = quickSelectedStudent?.name ?? 'student';
			open = false;
			quickStudentSearch = '';
			quickSelectedStudent = null;
			quickReason = '';
			quickFiles = [];
			quickFileErrors = [];
			quickStagedUrls = [];
			oncreated(selectedName);
		} catch (error) {
			quickError = describeError(error, 'Quick-excuse failed.');
		} finally {
			quickBusy = false;
		}
	};
</script>

{#if open}
	<div class="overlay" role="presentation">
		<div
			class="modal excuse-modal"
			role="dialog"
			aria-modal="true"
			aria-labelledby="quick-title"
			tabindex="-1"
			use:trapFocus={{ onEscape: closeQuick }}
		>
			<h2 id="quick-title">New quick-excuse (Path A)</h2>
			<p class="modal-sub">
				Approves immediately — for direct-knowledge cases. Min {EXCUSE_REASON_MIN_LENGTH}-char
				reason.
			</p>
			<div class="quick-grid">
				<div class="field">
					<label class="form-label" for="quick-student-search">Student</label>
					<input
						id="quick-student-search"
						class="form-input"
						type="search"
						placeholder="Search by name or student number"
						bind:value={quickStudentSearch}
						disabled={quickRosterLoading}
					/>
					{#if quickRosterLoading}
						<p class="modal-sub">Loading students…</p>
					{:else if quickRosterError}
						<p class="error">{quickRosterError}</p>
					{:else if quickRoster.length === 0}
						<p class="modal-sub">No students in this offering.</p>
					{:else}
						<select
							id="quick-student"
							class="form-input"
							size={Math.min(6, quickRoster.length)}
							onchange={(e) => {
								const id = Number(e.currentTarget.value);
								quickSelectedStudent = quickRoster.find((s) => s.id === id) ?? null;
							}}
						>
							{#each quickRoster.filter((s) => {
								const q = quickStudentSearch.trim().toLowerCase();
								if (!q) return true;
								return (
									s.name.toLowerCase().includes(q) ||
									s.studentId.toLowerCase().includes(q)
								);
							}) as student (student.id ?? student.studentId)}
								<option value={student.id} selected={quickSelectedStudent?.id === student.id}>
									{student.name} · {student.studentId}
									{student.section ? ` · ${student.section}` : ''}
								</option>
							{/each}
						</select>
						{#if quickSelectedStudent}
							<p class="modal-sub">
								Selected: {quickSelectedStudent.name} ({quickSelectedStudent.studentId})
								{quickSelectedStudent.section
									? ` · Section ${quickSelectedStudent.section}`
									: ''}
							</p>
						{/if}
					{/if}
				</div>
				<div class="field">
					<label class="form-label" for="quick-course">Course</label>
					{#if quickEnrolledLoading}
						<p class="modal-sub" role="status">Loading enrolled courses…</p>
					{/if}
					{#if quickEnrolledError}
						<p class="error">{quickEnrolledError}</p>
					{/if}
					<select id="quick-course" class="form-input" bind:value={quickCourse}>
						{#each [...quickEnrolledCourseCodes, ...courseOptions.filter((c) => !quickEnrolledCourseCodes.includes(c))] as option (option)}
							<option value={option}>{option}</option>
						{/each}
					</select>
				</div>
				{#if quickSessions.length > 0}
					<div class="field">
						<label class="form-label" for="quick-session">Session</label>
						<select id="quick-session" class="form-input" bind:value={quickSessionId}>
							{#each quickVisibleSessions as session (session.id)}
								<option value={session.id}>#{session.id} · {session.code}</option>
							{/each}
						</select>
					</div>
				{/if}
				<div class="field">
					<label class="form-label" for="quick-original">Original status</label>
					<select id="quick-original" class="form-input" bind:value={quickOriginal}>
						{#each originalOptions as option (option)}
							<option value={option}>{option}</option>
						{/each}
					</select>
				</div>
			</div>
			<label class="form-label" for="quick-reason"
				>Reason (min {EXCUSE_REASON_MIN_LENGTH} chars)</label
			>
			<textarea
				id="quick-reason"
				class="form-input area"
				rows={3}
				placeholder="e.g. Student informed me after class…"
				bind:value={quickReason}
			></textarea>
			<label class="form-label" for="quick-files"
				>Evidence (optional — with files this files as with-evidence)</label
			>
			<input
				id="quick-files"
				class="form-input"
				type="file"
				multiple
				accept=".pdf,.jpg,.jpeg,.png,.heic"
				disabled={quickBusy}
				onchange={(e) => onQuickFiles(e.currentTarget.files)}
			/>
			{#if quickFiles.length > 0}
				<ul class="files">
					{#each quickFiles as file, i (file.name + file.size)}
						<li>
							<span>{file.name} · {(file.size / 1024).toFixed(0)} KB</span>
							<button
								class="link-btn"
								type="button"
								disabled={quickBusy}
								onclick={() => (quickFiles = quickFiles.filter((_, j) => j !== i))}
							>
								Remove
							</button>
						</li>
					{/each}
				</ul>
			{/if}
			{#each quickFileErrors as message (message)}
				<p class="error">{message}</p>
			{/each}
			{#if quickStagedUrls.length > 0 && quickFiles.length > 0}
				<p class="modal-sub" role="status">
					{quickStagedUrls.length} file{quickStagedUrls.length === 1 ? '' : 's'} uploaded — retry
					the remaining.
				</p>
			{/if}
			{#if quickUploading}
				<p class="modal-sub" role="status">{quickUploadStatus || 'Uploading evidence…'}</p>
			{/if}
			{#if quickError}
				<p class="error">{quickError}</p>
			{/if}
			<div class="modal-actions">
				<button class="btn btn-ghost" type="button" disabled={quickBusy} onclick={closeQuick}>
					Cancel
				</button>
				<button
					class="btn btn-primary"
					type="button"
					aria-busy={quickBusy}
					disabled={quickBusy}
					onclick={() => void doQuickExcuse()}
				>
					{quickBusy ? 'Saving…' : 'Excuse now'}
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.overlay {
		position: fixed;
		inset: 0;
		z-index: 100;
		background: var(--overlay);
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 1rem;
	}

	.modal {
		width: 100%;
		max-width: 560px;
		max-height: 90vh;
		overflow-y: auto;
		background: var(--bg-card);
		border-radius: 12px;
		box-shadow: var(--shadow-lg);
		padding: 1.5rem;
	}

	.modal h2 {
		margin: 0 0 0.25rem;
		font-size: 1.125rem;
		color: var(--text);
	}

	.modal-sub {
		margin: 0 0 1rem;
		font-size: 0.875rem;
		color: var(--text-muted);
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 0.4375rem;
		min-width: 0;
	}

	.form-label {
		font-size: 0.8125rem;
		font-weight: 600;
		letter-spacing: 0.02em;
		color: var(--text-secondary);
	}

	.area {
		width: 100%;
		resize: vertical;
		margin-top: 0.5rem;
	}

	.files {
		margin: 0;
		padding-left: 1.25rem;
	}

	.files li {
		margin-bottom: 0.25rem;
	}

	.link-btn {
		border: 0;
		background: none;
		padding: 0;
		margin-left: 0.5rem;
		color: var(--accent);
		font: inherit;
		font-weight: 600;
		cursor: pointer;
		text-decoration: underline;
	}

	.link-btn:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}

	.error {
		margin: 0.75rem 0 0;
		color: var(--danger-strong);
		font-weight: 600;
		font-size: 0.875rem;
	}

	.modal-actions {
		display: flex;
		gap: 0.75rem;
		justify-content: flex-end;
		margin-top: 1rem;
		flex-wrap: wrap;
	}

	.quick-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 1rem;
		margin-bottom: 1rem;
	}

	@media (max-width: 640px) {
		.quick-grid {
			grid-template-columns: 1fr;
		}
	}
</style>
