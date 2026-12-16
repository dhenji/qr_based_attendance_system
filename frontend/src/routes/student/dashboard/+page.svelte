<script lang="ts">
	import EmptyState from '$lib/components/EmptyState.svelte';
	import Skeleton from '$lib/components/Skeleton.svelte';
	import { onMount } from 'svelte';
	import {
		studentState,
		initStudent,
		complianceRate,
		hasDashboardData,
		scansToday,
		totalScans,
	} from '$lib/features/student/store.svelte';
	import DashboardStats from '$lib/features/student/components/DashboardStats.svelte';
	import { Routes } from '$lib/shared/constants/routes';
	import {
		anchorClock,
		clockAt,
		CLOCK_TICK_MS,
		formatInZone,
		formatWallClock,
		meetingStatusAt,
		zonedClock,
		zonedDateInputValue,
		type ClockAnchor
	} from '$lib/shared/utils/schedule';
	import type { TodayScheduleStatus } from '$lib/shared/types';

	// `today_schedule` is already filtered to the institution's weekday and
	// sorted by start time; the page only labels each row.
	const STATUS_LABELS: Record<TodayScheduleStatus, string> = {
		upcoming: 'Upcoming',
		in_progress: 'In progress',
		completed: 'Completed',
	};

	onMount(() => {
		initStudent();
	});

	const firstName = $derived(studentState.student?.firstName ?? 'Student');

	// The server labels each schedule row at request time, which goes stale
	// while the page stays open. Anchor that instant to the monotonic clock and
	// re-label locally: the device's wall clock/zone never participates, so a
	// skewed device cannot move a class between statuses.
	let elapsedMs = $state(0);
	let clockAnchor = $state<ClockAnchor | null>(null);

	$effect(() => {
		const current = studentState.dashboard.current_time;
		const timezone = studentState.dashboard.timezone;
		if (!current || !timezone) {
			clockAnchor = null;
			elapsedMs = 0;
			return;
		}

		const startedAt = performance.now();
		clockAnchor = anchorClock(current, startedAt);
		elapsedMs = 0;
		const id = window.setInterval(() => {
			elapsedMs = performance.now() - startedAt;
		}, CLOCK_TICK_MS);
		return () => window.clearInterval(id);
	});

	const nowIso = $derived(clockAnchor === null ? null : clockAt(clockAnchor, elapsedMs));

	const today = $derived(
		nowIso === null
			? ''
			: formatInZone(nowIso, studentState.dashboard.timezone, {
					weekday: 'long',
					year: 'numeric',
					month: 'long',
					day: 'numeric',
				})
	);

	// Server status is the fallback only when the clock/row cannot be parsed,
	// or once the anchored clock has crossed midnight: `today_schedule` is the
	// server's day, so re-labelling yesterday's rows against a new day's minutes
	// would resurrect them as "upcoming".
	const scheduleRows = $derived.by(() => {
		const dashboard = studentState.dashboard;
		if (nowIso === null) return dashboard.today_schedule;
		const clock = zonedClock(nowIso, dashboard.timezone);
		if (clock === null) return dashboard.today_schedule;

		const serverDay = zonedDateInputValue(dashboard.current_time, dashboard.timezone);
		const currentDay = zonedDateInputValue(nowIso, dashboard.timezone);
		if (serverDay && currentDay && serverDay !== currentDay) return dashboard.today_schedule;

		return dashboard.today_schedule.map((entry) => ({
			...entry,
			status:
				meetingStatusAt(
					entry.schedule_start_time,
					entry.schedule_end_time,
					clock.minutes
				) ?? entry.status,
		}));
	});
</script>

<div class="dashboard">
	<header class="header">
		<div>
			<h1>Welcome, {firstName}</h1>
			{#if today}<p class="muted">{today}</p>{/if}
		</div>
	</header>

	{#if studentState.error}
		<p class="error">{studentState.error} <button class="retry-btn" onclick={() => void initStudent()}>Try again</button></p>
	{/if}

	<section class="hero">
		<DashboardStats complianceRate={complianceRate()} hasData={hasDashboardData()} />
	</section>

	<section class="kpis">
		<div class="kpi">
			<span class="kpi-value">{studentState.loading ? '—' : scansToday()}</span>
			<span class="kpi-label">Scans today</span>
		</div>
		<div class="kpi">
			<span class="kpi-value">{studentState.loading ? '—' : totalScans()}</span>
			<span class="kpi-label">Total scans</span>
		</div>
	</section>

	<a class="scan-btn" href={Routes.SCAN}>Scan QR Attendance</a>

	<section class="card">
		<h2 class="section-title">Today's Schedule</h2>
		{#if studentState.loading}
			<div class="skeleton-stack" role="status" aria-busy="true">
				<span class="sr-only">Loading today's schedule…</span>
				<Skeleton height={14} width="55%" />
				<Skeleton height={14} width="72%" />
				<Skeleton height={14} width="48%" />
			</div>
		{:else if scheduleRows.length > 0}
			<ul>
				{#each scheduleRows as entry (entry.offering_id)}
					<li>
						<div class="class-info">
							<strong class="mono-data">{entry.course_code}</strong> — {entry.course_name}
							<span class="muted mono-data">
								{formatWallClock(entry.schedule_start_time)}–{formatWallClock(entry.schedule_end_time)}
							</span>
							{#if entry.classroom_name}
								<span class="muted">{entry.classroom_name}</span>
							{/if}
						</div>
						<span class="status-badge {entry.status}">{STATUS_LABELS[entry.status]}</span>
					</li>
				{/each}
			</ul>
		{:else}
			<EmptyState icon="calendar" title="No classes scheduled for today." />
		{/if}
	</section>
</div>

<style>
	.dashboard {
		display: flex;
		flex-direction: column;
		gap: 2rem;
	}

	/* One orchestrated entrance, top to bottom — sweep in once per visit and
	 * settle. Static-ness is respected under prefers-reduced-motion: the
	 * media query below turns the whole sequence off. */
	.dashboard > * {
		animation: rise-in 0.35s ease-out both;
	}

	.dashboard > *:nth-child(2) {
		animation-delay: 60ms;
	}

	.dashboard > *:nth-child(3) {
		animation-delay: 120ms;
	}

	.dashboard > *:nth-child(4) {
		animation-delay: 180ms;
	}

	.dashboard > *:nth-child(5) {
		animation-delay: 240ms;
	}

	.dashboard > *:nth-child(6) {
		animation-delay: 300ms;
	}

	@keyframes rise-in {
		from {
			opacity: 0;
			transform: translateY(14px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.dashboard > * {
			animation: none;
		}
	}

	.header h1 {
		font-size: 1.625rem;
		font-weight: 700;
		color: var(--text);
		margin: 0 0 0.25rem;
	}

	.muted {
		color: var(--text-muted);
		font-size: 0.875rem;
		margin: 0;
	}

	.hero {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}

	.kpis {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 1rem;
	}

	.kpi {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 1.25rem;
		background: var(--bg-card);
		border: 1px solid var(--border);
		border-radius: 8px;
	}

	.kpi-value {
		font-family: var(--font-data);
		font-variant-numeric: tabular-nums;
		font-size: 1.75rem;
		font-weight: 500;
		color: var(--text);
		line-height: 1;
	}

	.kpi-label {
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	.scan-btn {
		display: block;
		width: 100%;
		padding: 1.125rem;
		background: var(--brand);
		color: var(--on-brand);
		border: none;
		border-radius: 8px;
		font-size: 1rem;
		font-weight: 700;
		text-align: center;
		text-decoration: none;
		cursor: pointer;
		box-shadow: 0 4px 14px rgba(30, 58, 95, 0.25);
		transition: box-shadow 0.15s ease, transform 0.15s ease, background 0.15s ease;
	}

	.scan-btn:hover {
		background: var(--brand-hover);
		transform: translateY(-1px);
		box-shadow: 0 6px 18px rgba(30, 58, 95, 0.3);
	}

	.card {
		background: var(--bg-card);
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 2rem;
		box-shadow: var(--shadow-sm);
		transition: box-shadow 0.15s ease;
	}

	.card:hover {
		box-shadow: 0 6px 24px rgba(15, 23, 42, 0.1);
	}

	.section-title {
		font-size: 1.0625rem;
		font-weight: 700;
		color: var(--text);
		margin: 0 0 1rem;
	}

	ul {
		list-style: none;
		padding: 0;
		margin: 0;
	}

	li {
		padding: 0.75rem;
		border-bottom: 1px solid var(--divider);
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
		justify-content: space-between;
	}

	.class-info {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem 0.5rem;
		align-items: baseline;
		min-width: 0;
	}

	.status-badge {
		padding: 0.125rem 0.5rem;
		border-radius: 999px;
		background: var(--bg-muted);
		color: var(--text-muted);
		font-size: 0.75rem;
		font-weight: 600;
		white-space: nowrap;
	}

	.status-badge.upcoming {
		background: var(--info-bg);
		color: var(--info-text);
	}

	.status-badge.in_progress {
		background: var(--success-bg);
		color: var(--success);
	}

	li:last-child {
		border-bottom: none;
	}

	.error {
		color: var(--danger);
		margin: 0;
	}

	.retry-btn {
		margin-left: 0.75rem;
		background: var(--bg-card);
		border: 1px solid var(--border-strong);
		border-radius: 8px;
		padding: 0.375rem 0.875rem;
		font-size: 0.875rem;
		font-weight: 600;
		font-family: inherit;
		color: var(--brand);
		cursor: pointer;
	}
</style>