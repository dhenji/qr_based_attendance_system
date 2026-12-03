<script lang="ts">
	import EmptyState from '$lib/components/EmptyState.svelte';
	import Pagination from '$lib/components/Pagination.svelte';
	import SkeletonTable from '$lib/components/SkeletonTable.svelte';
	import { listExcuseRequests, type ExcuseFilters } from '$lib/features/excuse/service';
	import { originalLabel, truncated, typeLabel } from '$lib/features/excuse/labels';
	import { isMockMode } from '$lib/api/client';
	import { PROFESSOR_COURSES } from '$lib/features/professor/mock';
	import {
		initProfessorCourses,
		professorState
	} from '$lib/features/professor/store.svelte';
	import type { ExcuseInitiatedVia, ExcuseOriginalStatus, ExcuseRequest, ExcuseStatus } from '$lib/shared/types/excuse';
	import { formatDate } from '$lib/shared/utils/format';
	import { debounce } from '$lib/shared/utils/debounce';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { onMount } from 'svelte';
	import ExcuseQuickModal from './components/ExcuseQuickModal.svelte';
	import ExcuseDetailModal from './components/ExcuseDetailModal.svelte';

	type QueueRow = ExcuseRequest;

	const statusOptions: Array<'All' | ExcuseStatus> = ['All', 'pending', 'approved', 'rejected'];

	// Course directory: mock fixtures until the live assignments warm it. The
	// queue rows already join live course identity in excuse/service.ts, so the
	// filter options and quick-excuse lookup read the same source — a
	// professor whose real courses differ from the fixtures gets working
	// filters instead of options that match nothing.
	type DirectoryEntry = {
		courseCode: string;
		courseName: string;
		section: string;
		offeringId: number;
	};

	let directory = $state<DirectoryEntry[]>(PROFESSOR_COURSES);
	const courseOptions = $derived([...new Set(directory.map((c) => c.courseCode))].sort());

	$effect(() => {
		let cancelled = false;
		if (isMockMode()) return;
		void initProfessorCourses().then(() => {
			if (cancelled || professorState.coursesError) return;
			const warmed: DirectoryEntry[] = professorState.courses.map((c) => ({
				courseCode: c.courseCode,
				courseName: c.courseName,
				section: c.sections.length > 0 ? c.sections.join(', ') : '—',
				offeringId: c.offeringId
			}));
			if (warmed.length > 0) directory = warmed;
		});
		return () => {
			cancelled = true;
		};
	});

	let searchInput = $state('');
	let search = $state('');
	let course = $state('All');
	let section = $state('All');
	let initiatedVia = $state<'All' | ExcuseInitiatedVia>('All');
	let hasEvidence = $state<'All' | 'yes' | 'no'>('All');
	let originalStatus = $state<'All' | ExcuseOriginalStatus>('All');
	let reviewer = $state('');
	let status = $state<'All' | ExcuseStatus>('pending');
	let from = $state('');
	let to = $state('');
	let submittedFrom = $state('');
	let submittedTo = $state('');
	let reviewedFrom = $state('');
	let reviewedTo = $state('');
	let sortBy = $state<'requested_at' | 'reviewed_at' | 'status' | 'student_name' | 'id'>('requested_at');
	let sortDir = $state<'asc' | 'desc'>('desc');
	let pageSize = $state(10);
	let showAdvanced = $state(false);
	let currentPage = $state(1);
	let rows = $state<QueueRow[]>([]);
	let total = $state(0);
	let counts = $state({ pending: 0, approved: 0, rejected: 0 });
	let isLoading = $state(true);
	let loadError = $state<string | null>(null);
	let reloadToken = $state(0);

	let selected = $state<QueueRow | null>(null);
	let quickOpen = $state(false);
	let notice = $state<string | null>(null);

	// Reset selections the warmed directory invalidates (same convention as
	// the reports page filters).
	$effect(() => {
		if (course !== 'All' && !courseOptions.includes(course)) course = 'All';
	});

	const searchDebounced = debounce((value: string) => {
		search = value.trim();
		currentPage = 1;
	});

	$effect(() => {
		searchDebounced(searchInput);
		return () => searchDebounced.cancel();
	});

	let urlReady = $state(false);

	onMount(() => {
		const p = $page.url.searchParams;
		if (p.get('status')) status = p.get('status') as 'All' | ExcuseStatus;
		if (p.get('course')) course = p.get('course')!;
		if (p.get('section')) section = p.get('section')!;
		if (p.get('initiated_via')) initiatedVia = p.get('initiated_via') as 'All' | ExcuseInitiatedVia;
		if (p.get('has_evidence')) hasEvidence = p.get('has_evidence') === 'true' ? 'yes' : 'no';
		if (p.get('original_status')) originalStatus = p.get('original_status') as 'All' | ExcuseOriginalStatus;
		if (p.get('reviewer')) reviewer = p.get('reviewer')!;
		if (p.get('search')) searchInput = p.get('search')!;
		if (p.get('from')) from = p.get('from')!;
		if (p.get('to')) to = p.get('to')!;
		if (p.get('submitted_from')) submittedFrom = p.get('submitted_from')!;
		if (p.get('submitted_to')) submittedTo = p.get('submitted_to')!;
		if (p.get('reviewed_from')) reviewedFrom = p.get('reviewed_from')!;
		if (p.get('reviewed_to')) reviewedTo = p.get('reviewed_to')!;
		if (p.get('sort_by')) sortBy = p.get('sort_by') as typeof sortBy;
		if (p.get('sort_dir')) sortDir = p.get('sort_dir') as 'asc' | 'desc';
		if (p.get('size')) pageSize = Number(p.get('size')) || pageSize;
		if (p.get('page')) currentPage = Number(p.get('page')) || currentPage;
		urlReady = true;
	});

	$effect(() => {
		if (!urlReady) return;
		const params = new URLSearchParams();
		if (status !== 'All') params.set('status', status);
		if (course !== 'All') params.set('course', course);
		if (section !== 'All') params.set('section', section);
		if (initiatedVia !== 'All') params.set('initiated_via', initiatedVia);
		if (hasEvidence !== 'All') params.set('has_evidence', hasEvidence === 'yes' ? 'true' : 'false');
		if (originalStatus !== 'All') params.set('original_status', originalStatus);
		if (reviewer) params.set('reviewer', reviewer);
		if (search) params.set('search', search);
		if (from) params.set('from', from);
		if (to) params.set('to', to);
		if (submittedFrom) params.set('submitted_from', submittedFrom);
		if (submittedTo) params.set('submitted_to', submittedTo);
		if (reviewedFrom) params.set('reviewed_from', reviewedFrom);
		if (reviewedTo) params.set('reviewed_to', reviewedTo);
		if (sortBy !== 'requested_at') params.set('sort_by', sortBy);
		if (sortDir !== 'desc') params.set('sort_dir', sortDir);
		if (pageSize !== 10) params.set('size', String(pageSize));
		if (currentPage > 1) params.set('page', String(currentPage));
		const query = params.toString();
		void goto(query ? `?${query}` : '?', { replaceState: true, keepFocus: true, noScroll: true });
	});

	const buildFilters = (): ExcuseFilters => {
		let start = from || undefined;
		let end = to || undefined;
		if (start && end && start > end) [start, end] = [end, start];
		let sStart = submittedFrom || undefined;
		let sEnd = submittedTo || undefined;
		if (sStart && sEnd && sStart > sEnd) [sStart, sEnd] = [sEnd, sStart];
		let rStart = reviewedFrom || undefined;
		let rEnd = reviewedTo || undefined;
		if (rStart && rEnd && rStart > rEnd) [rStart, rEnd] = [rEnd, rStart];
		return {
			status: status === 'All' ? undefined : status,
			course: course === 'All' ? undefined : course,
			section: section === 'All' ? undefined : section,
			initiatedVia: initiatedVia === 'All' ? undefined : initiatedVia,
			hasEvidence: hasEvidence === 'All' ? undefined : hasEvidence === 'yes',
			originalStatus: originalStatus === 'All' ? undefined : originalStatus,
			reviewer: reviewer || undefined,
			search: search || undefined,
			from: start,
			to: end,
			submittedFrom: sStart,
			submittedTo: sEnd,
			reviewedFrom: rStart,
			reviewedTo: rEnd,
			sortBy: sortBy,
			sortDir: sortDir,
			page: currentPage,
			size: pageSize
		};
	};

	$effect(() => {
		const query = buildFilters();
		reloadToken;

		let cancelled = false;
		isLoading = true;
		loadError = null;

		const load = async () => {
			try {
				const result = await listExcuseRequests(query);
				if (cancelled) return;
				rows = result.items;
				total = result.total;
				counts = result.counts;
				if (result.page !== currentPage) currentPage = result.page;
			} catch {
				if (!cancelled) loadError = 'Excuse requests could not be loaded.';
			} finally {
				if (!cancelled) isLoading = false;
			}
		};

		void load();
		return () => {
			cancelled = true;
		};
	});

	const pageCount = $derived(Math.max(1, Math.ceil(total / pageSize)));
	const rangeText = $derived.by(() => {
		if (total === 0) return '0 of 0 requests';
		const start = (currentPage - 1) * pageSize + 1;
		const end = Math.min(currentPage * pageSize, total);
		return `${start}–${end} of ${total} requests`;
	});

	const summaryText = $derived(
		`Pending ${counts.pending} · Approved ${counts.approved} · Rejected ${counts.rejected}`
	);

	const hasActiveFilters = $derived(
		status !== 'All' ||
			course !== 'All' ||
			section !== 'All' ||
			initiatedVia !== 'All' ||
			hasEvidence !== 'All' ||
			originalStatus !== 'All' ||
			reviewer !== '' ||
			search !== '' ||
			from !== '' ||
			to !== '' ||
			submittedFrom !== '' ||
			submittedTo !== '' ||
			reviewedFrom !== '' ||
			reviewedTo !== ''
	);

	const resetFilters = () => {
		search = '';
		course = 'All';
		section = 'All';
		initiatedVia = 'All';
		hasEvidence = 'All';
		originalStatus = 'All';
		reviewer = '';
		status = 'All';
		from = '';
		to = '';
		submittedFrom = '';
		submittedTo = '';
		reviewedFrom = '';
		reviewedTo = '';
		sortBy = 'requested_at';
		sortDir = 'desc';
		pageSize = 10;
		currentPage = 1;
	};

	const openDetail = (row: QueueRow) => {
		selected = row;
	};

	const closeDetail = () => {
		selected = null;
	};

	const handleDetailUpdated = (updated: ExcuseRequest, message: string) => {
		selected = updated;
		notice = message;
		reloadToken += 1;
	};

	const handleQuickCreated = (studentName: string) => {
		quickOpen = false;
		notice = `Quick-excused ${studentName} — approved immediately.`;
		status = 'approved';
		currentPage = 1;
		reloadToken += 1;
	};
</script>

<div class="excuses">
	<header class="header">
		<div>
			<h1>Excuse Requests</h1>
			<p class="muted">Review queue for your courses · {rangeText}</p>
			<p class="muted">Student requests need your review — quick-excuses approve immediately (D21).</p>
		</div>
		<button class="btn btn-primary" type="button" onclick={() => (quickOpen = true)}>New excuse</button>
	</header>

	{#if notice}
		<p class="notice" role="status">{notice}</p>
	{/if}

	<section class="summary-cards" aria-label="Excuse request summary">
		<div class="summary-card">
			<span class="summary-label">Total</span>
			<span class="summary-value">{counts.pending + counts.approved + counts.rejected}</span>
		</div>
		<div class="summary-card">
			<span class="summary-label">Pending</span>
			<span class="summary-value">{counts.pending}</span>
		</div>
		<div class="summary-card">
			<span class="summary-label">Approved</span>
			<span class="summary-value">{counts.approved}</span>
		</div>
		<div class="summary-card">
			<span class="summary-label">Rejected</span>
			<span class="summary-value">{counts.rejected}</span>
		</div>
	</section>

	<section class="card filters" aria-label="Excuse filters">
		<div class="filter-grid">
			<div class="field">
				<label class="form-label" for="search">Search</label>
				<input
					id="search"
					class="form-input"
					type="search"
					placeholder="Student, number, code…"
					bind:value={search}
					oninput={() => (currentPage = 1)}
				/>
			</div>
			<div class="field">
				<label class="form-label" for="course">Course</label>
				<select
					id="course"
					class="form-input"
					bind:value={course}
					onchange={() => (currentPage = 1)}
				>
					<option value="All">All courses</option>
					{#each courseOptions as option (option)}
						<option value={option}>{option}</option>
					{/each}
				</select>
			</div>
			<div class="field">
				<label class="form-label" for="status">Status</label>
				<select
					id="status"
					class="form-input"
					bind:value={status}
					onchange={() => (currentPage = 1)}
				>
					{#each statusOptions as option (option)}
						<option value={option}>{option === 'All' ? 'All statuses' : option}</option>
					{/each}
				</select>
			</div>
			<div class="field">
				<label class="form-label" for="from">From</label>
				<input
					id="from"
					class="form-input"
					type="date"
					bind:value={from}
					onchange={() => (currentPage = 1)}
				/>
			</div>
			<div class="field">
				<label class="form-label" for="to">To</label>
				<input
					id="to"
					class="form-input"
					type="date"
					bind:value={to}
					onchange={() => (currentPage = 1)}
				/>
			</div>
		</div>
		<div class="filter-actions">
			<button
				class="btn btn-ghost"
				type="button"
				aria-expanded={showAdvanced}
				aria-controls="advanced-filters"
				onclick={() => (showAdvanced = !showAdvanced)}
			>
				{showAdvanced ? 'Hide advanced filters' : 'Show advanced filters'}
			</button>
			<button class="btn btn-ghost" type="button" onclick={resetFilters}>Reset filters</button>
		</div>

		{#if showAdvanced}
			<div id="advanced-filters" class="advanced-filters">
				<div class="field">
					<label class="form-label" for="section">Section</label>
					<select
						id="section"
						class="form-input"
						bind:value={section}
						onchange={() => (currentPage = 1)}
					>
						<option value="All">All sections</option>
						{#each [...new Set(directory.map((c) => c.section))].filter((s) => s && s !== '—') as sec (sec)}
							<option value={sec}>{sec}</option>
						{/each}
					</select>
				</div>
				<div class="field">
					<label class="form-label" for="initiated-via">Type</label>
					<select
						id="initiated-via"
						class="form-input"
						bind:value={initiatedVia}
						onchange={() => (currentPage = 1)}
					>
						<option value="All">All types</option>
						<option value="quick">Quick</option>
						<option value="prof_with_evidence">With evidence</option>
						<option value="request">Student request</option>
					</select>
				</div>
				<div class="field">
					<label class="form-label" for="has-evidence">Has evidence</label>
					<select
						id="has-evidence"
						class="form-input"
						bind:value={hasEvidence}
						onchange={() => (currentPage = 1)}
					>
						<option value="All">All</option>
						<option value="yes">With attachments</option>
						<option value="no">Without attachments</option>
					</select>
				</div>
				<div class="field">
					<label class="form-label" for="original-status">Original status</label>
					<select
						id="original-status"
						class="form-input"
						bind:value={originalStatus}
						onchange={() => (currentPage = 1)}
					>
						<option value="All">All</option>
						<option value="absent">Absent</option>
						<option value="late">Late</option>
						<option value="rejected">Rejected</option>
						<option value="unknown">Unknown</option>
					</select>
				</div>
				<div class="field">
					<label class="form-label" for="reviewer">Reviewer</label>
					<input
						id="reviewer"
						class="form-input"
						type="search"
						placeholder="Name or email"
						bind:value={reviewer}
						oninput={() => (currentPage = 1)}
					/>
				</div>
				<div class="field">
					<label class="form-label" for="submitted-from">Submitted from</label>
					<input
						id="submitted-from"
						class="form-input"
						type="date"
						bind:value={submittedFrom}
						onchange={() => (currentPage = 1)}
					/>
				</div>
				<div class="field">
					<label class="form-label" for="submitted-to">Submitted to</label>
					<input
						id="submitted-to"
						class="form-input"
						type="date"
						bind:value={submittedTo}
						onchange={() => (currentPage = 1)}
					/>
				</div>
				<div class="field">
					<label class="form-label" for="reviewed-from">Reviewed from</label>
					<input
						id="reviewed-from"
						class="form-input"
						type="date"
						bind:value={reviewedFrom}
						onchange={() => (currentPage = 1)}
					/>
				</div>
				<div class="field">
					<label class="form-label" for="reviewed-to">Reviewed to</label>
					<input
						id="reviewed-to"
						class="form-input"
						type="date"
						bind:value={reviewedTo}
						onchange={() => (currentPage = 1)}
					/>
				</div>
				<div class="field">
					<label class="form-label" for="sort-by">Sort by</label>
					<select
						id="sort-by"
						class="form-input"
						bind:value={sortBy}
						onchange={() => (currentPage = 1)}
					>
						<option value="requested_at">Newest first</option>
						<option value="reviewed_at">Review date</option>
						<option value="student_name">Student name</option>
						<option value="status">Status</option>
						<option value="id">Request ID</option>
					</select>
				</div>
				<div class="field">
					<label class="form-label" for="sort-dir">Direction</label>
					<select
						id="sort-dir"
						class="form-input"
						bind:value={sortDir}
						onchange={() => (currentPage = 1)}
					>
						<option value="desc">Descending</option>
						<option value="asc">Ascending</option>
					</select>
				</div>
				<div class="field">
					<label class="form-label" for="page-size">Page size</label>
					<select
						id="page-size"
						class="form-input"
						bind:value={pageSize}
						onchange={() => (currentPage = 1)}
					>
						<option value={10}>10</option>
						<option value={25}>25</option>
						<option value={50}>50</option>
					</select>
				</div>
			</div>
		{/if}
	</section>

	{#if hasActiveFilters}
		<div class="filter-chips" aria-label="Active filters">
			{#if status !== 'All'}
				<button class="chip" type="button" onclick={() => { status = 'All'; currentPage = 1; }}>Status: {status} ×</button>
			{/if}
			{#if course !== 'All'}
				<button class="chip" type="button" onclick={() => { course = 'All'; currentPage = 1; }}>Course: {course} ×</button>
			{/if}
			{#if section !== 'All'}
				<button class="chip" type="button" onclick={() => { section = 'All'; currentPage = 1; }}>Section: {section} ×</button>
			{/if}
			{#if initiatedVia !== 'All'}
				<button class="chip" type="button" onclick={() => { initiatedVia = 'All'; currentPage = 1; }}>Type: {initiatedVia} ×</button>
			{/if}
			{#if hasEvidence !== 'All'}
				<button class="chip" type="button" onclick={() => { hasEvidence = 'All'; currentPage = 1; }}>Evidence: {hasEvidence} ×</button>
			{/if}
			{#if originalStatus !== 'All'}
				<button class="chip" type="button" onclick={() => { originalStatus = 'All'; currentPage = 1; }}>Original: {originalStatus} ×</button>
			{/if}
			{#if reviewer}
				<button class="chip" type="button" onclick={() => { reviewer = ''; currentPage = 1; }}>Reviewer: {reviewer} ×</button>
			{/if}
			{#if search}
				<button class="chip" type="button" onclick={() => { searchInput = ''; search = ''; currentPage = 1; }}>Search: {search} ×</button>
			{/if}
			{#if from || to}
				<button class="chip" type="button" onclick={() => { from = ''; to = ''; currentPage = 1; }}>Date: {from || '…'} → {to || '…'} ×</button>
			{/if}
			<button class="chip chip-clear" type="button" onclick={resetFilters}>Clear all ×</button>
		</div>
	{/if}

	{#if loadError}
		<section class="card">
			<p class="error">{loadError}</p>
			<button class="btn btn-secondary" type="button" onclick={() => (reloadToken += 1)}>
				Try again
			</button>
		</section>
	{:else if isLoading && rows.length === 0}
		<SkeletonTable rows={6} cols={6} label="Loading excuse requests…" />
	{:else if rows.length === 0}
		<section class="card">
			<EmptyState icon="file" title="No excuse requests match these filters" hint="Try widening the date range or clearing filters.">
				{#if hasActiveFilters}
					<button class="btn btn-ghost" type="button" onclick={resetFilters}>Clear all filters</button>
				{/if}
			</EmptyState>
		</section>
	{:else}
		<section class="card table-card" aria-label="Excuse requests table">
			<div class="table-wrap" role="region" aria-label="Excuse requests">
				<table>
					<thead>
						<tr>
							<th scope="col">Student</th>
							<th scope="col">Course</th>
							<th scope="col">Session</th>
							<th scope="col">Type</th>
							<th scope="col">Reason</th>
							<th scope="col">Status</th>
							<th scope="col"><span class="sr-only">Action</span></th>
						</tr>
					</thead>
					<tbody>
						{#each rows as row (row.id)}
							<tr>
								<td>
									<div class="student-name">{row.studentName}</div>
									<div class="student-sub">{row.studentNumber} · Section {row.section}</div>
								</td>
								<td>
									<div class="course-name">{row.courseCode}</div>
									<div class="course-sub">{row.courseName}</div>
								</td>
								<td>
									<div class="mono">{row.sessionCode}</div>
									<div class="course-sub">{formatDate(row.sessionDate)}</div>
								</td>
								<td>{typeLabel(row)}</td>
								<td class="reason">{truncated(row.reason)}</td>
								<td>
									<span class="status status-{row.status}">{row.status}</span>
									<div class="status-sub">was {originalLabel(row.originalStatus)}</div>
									{#if row.reviewedByName}
										<div class="status-sub">by {row.reviewedByName}</div>
									{/if}
								</td>
								<td>
									<button
										class="mini"
										type="button"
										onclick={() => openDetail(row)}
										aria-label={`Review excuse ${row.id} for ${row.studentName}`}
									>
										Review
									</button>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<div class="table-foot">
				<p class="average">{summaryText}</p>
				<div class="no-print">
					<Pagination
						page={currentPage}
						totalPages={pageCount}
						onPageChange={(next) => (currentPage = next)}
						spacing={false}
						ariaLabel="Excuse pages"
					/>
				</div>
			</div>
		</section>
	{/if}
</div>

<ExcuseDetailModal row={selected} onclose={closeDetail} onupdated={handleDetailUpdated} />

<ExcuseQuickModal
	bind:open={quickOpen}
	{directory}
	{courseOptions}
	oncreated={handleQuickCreated}
/>

<style>
	.excuses {
		display: flex;
		flex-direction: column;
		gap: 1.5rem;
		max-width: 1000px;
		margin: 0 auto;
	}

	.header {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
	}

	.header h1 {
		font-family: 'DM Sans', system-ui, sans-serif;
		font-size: 1.625rem;
		font-weight: 700;
		color: var(--text);
		margin: 0 0 0.25rem;
	}

	.muted {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.875rem;
	}

	.notice {
		margin: 0;
		padding: 0.75rem 1rem;
		border-radius: 8px;
		background: var(--success-bg);
		border: 1px solid var(--success-bg);
		color: var(--success);
		font-size: 0.875rem;
		font-weight: 600;
	}

	.summary-cards {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 1rem;
	}

	.summary-card {
		background: var(--bg-card);
		border: 1px solid var(--border);
		border-radius: 12px;
		padding: 1rem 1.25rem;
		box-shadow: var(--shadow-sm);
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
	}

	.summary-label {
		font-size: 0.8125rem;
		font-weight: 600;
		color: var(--text-muted);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.summary-value {
		font-size: 1.5rem;
		font-weight: 700;
		color: var(--text);
	}

	@media (max-width: 640px) {
		.summary-cards {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	.card {
		background: var(--bg-card);
		border: 1px solid var(--border);
		border-radius: 12px;
		padding: 1.5rem;
		box-shadow: var(--shadow-sm);
	}

	.empty {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.9375rem;
	}

	.error {
		margin: 0.75rem 0 0;
		color: var(--danger-strong);
		font-weight: 600;
		font-size: 0.875rem;
	}

	.filter-grid {
		display: grid;
		gap: 1rem;
		grid-template-columns: repeat(5, minmax(0, 1fr));
	}

	.advanced-filters {
		display: grid;
		gap: 1rem;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		margin-top: 1rem;
		padding-top: 1rem;
		border-top: 1px solid var(--divider);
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

	.filter-actions {
		margin-top: 1rem;
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
		flex-wrap: wrap;
	}

	.filter-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: 0.75rem;
	}

	.chip {
		border: 1px solid var(--border-strong);
		background: var(--bg-card);
		color: var(--text-secondary);
		border-radius: 999px;
		padding: 0.25rem 0.625rem;
		font-size: 0.8125rem;
		font-weight: 600;
		cursor: pointer;
	}

	.chip:hover {
		background: var(--bg-hover);
	}

	.chip-clear {
		border-color: var(--danger);
		color: var(--danger-strong);
	}

	.btn-ghost {
		background: var(--bg-card);
		border-color: var(--border-strong);
		color: var(--brand);
	}

	.btn-ghost:hover:not(:disabled) {
		background: var(--bg-hover);
	}

	/* The modals are child components, so the scoped .btn-ghost rule above
	 * cannot reach their Cancel/Close buttons. Keep the same outlined ghost
	 * treatment through the dialogs' unique class. */
	:global(.excuse-modal .btn-ghost) {
		background: var(--bg-card);
		border-color: var(--border-strong);
		color: var(--brand);
	}

	:global(.excuse-modal .btn-ghost:hover:not(:disabled)) {
		background: var(--bg-hover);
	}

	.table-card {
		padding: 0;
		overflow: hidden;
	}

	.table-wrap {
		overflow-x: auto;
	}

	table {
		width: 100%;
		border-collapse: collapse;
		min-width: 760px;
	}

	th {
		text-align: left;
		padding: 0.75rem 1rem;
		background: var(--bg-page);
		border-bottom: 1px solid var(--border);
		font-size: 0.8125rem;
		font-weight: 600;
		color: var(--text-muted);
	}

	td {
		padding: 0.75rem 1rem;
		border-top: 1px solid var(--divider);
		font-size: 0.9375rem;
		color: var(--text);
		vertical-align: top;
	}

	tbody tr:first-child td {
		border-top: none;
	}

	.student-name,
	.course-name {
		font-weight: 600;
	}

	.student-sub,
	.course-sub,
	.status-sub {
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	.mono {
		font-family: 'JetBrains Mono', monospace;
		font-size: 0.8125rem;
	}

	.reason {
		max-width: 220px;
	}

	.status {
		display: inline-block;
		padding: 0.125rem 0.625rem;
		border-radius: 999px;
		font-size: 0.8125rem;
		font-weight: 600;
		text-transform: capitalize;
	}

	.status-pending {
		color: var(--warning-text);
		background: var(--warning-bg);
		border: 1px solid var(--warning-bg);
	}

	.status-approved {
		color: var(--success);
		background: var(--success-bg);
		border: 1px solid var(--success-bg);
	}

	.status-rejected {
		color: var(--danger-strong);
		background: var(--danger-bg);
		border: 1px solid var(--danger-bg);
	}

	.mini {
		background: var(--bg-card);
		border: 1px solid var(--border-strong);
		border-radius: 6px;
		padding: 0.375rem 0.75rem;
		font-size: 0.8125rem;
		font-weight: 600;
		font-family: inherit;
		color: var(--brand);
		cursor: pointer;
	}

	.mini:hover {
		background: var(--bg-hover);
	}

	.table-foot {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 1.25rem 1.5rem;
		border-top: 1px solid var(--divider);
	}

	.average {
		margin: 0;
		font-size: 0.9375rem;
		font-weight: 600;
		color: var(--text-secondary);
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
	}

	@media (max-width: 900px) {
		.filter-grid {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	@media (max-width: 640px) {
		.header {
			flex-direction: column;
		}

		.filter-grid {
			grid-template-columns: 1fr;
		}
	}
</style>
