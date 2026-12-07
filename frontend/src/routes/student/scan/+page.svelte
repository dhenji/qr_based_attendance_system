<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { initFaceModel } from '$lib/features/liveness/model';
	import {
		precheckScan,
		submitAttendanceScan,
		verifySessionCode,
		type SessionVerification
	} from '$lib/features/liveness/service';
	import { acquireGpsFix } from '$lib/features/liveness/gps';
	import { queryPermissionStatus } from '$lib/shared/location/manager';
	import {
		cacheSession,
		getCachedSession,
		newQueueId,
		queue
	} from '$lib/features/sync/service';
	import { createOutboxController } from '$lib/features/sync/outbox.svelte';
	import ScanQueueBanner from './components/ScanQueueBanner.svelte';
	import ScanEntryStep from './components/ScanEntryStep.svelte';
	import SessionConfirmation from './components/SessionConfirmation.svelte';
	import LocationCheckCard from './components/LocationCheckCard.svelte';
	import LivenessStep from './components/LivenessStep.svelte';
	import ScanResultOverlays from './components/ScanResultOverlays.svelte';
	import CameraPermissionDialog from './components/CameraPermissionDialog.svelte';
	import { initStudent, studentState } from '$lib/features/student/store.svelte';
	import { APIError, isMockMode } from '$lib/api/client';
	import { SCAN_ERROR_MESSAGES, toScanMessage } from '$lib/features/liveness/errors';
	import { attemptUpdateFromError } from '$lib/features/liveness/attempts';
	import { Routes } from '$lib/shared/constants/routes';
	import { isWithinGeofenceWithUncertainty } from '$lib/shared/utils/geo';
	import type { LivenessEvidence } from '$lib/shared/types';

	type Step = 'entry' | 'confirm' | 'location' | 'liveness';

	let sessionCode = $state('');
	let session = $state<SessionVerification | null>(null);
	let step = $state<Step>('entry');
	// D27 step-2 ID gate: the number is editable and compared server-side
	// case-insensitively (403 student_number_mismatch on spoof). Identity
	// always resolves from the authenticated user — the input can never
	// impersonate another student.
	let idNumber = $state('');
	let checkingId = $state(false);
	let verifiedNumber = $state('');
	let verifiedName = $state('');
	let precheckFailed = $state(false);
	let alreadyScannedStop = $state(false);
	let attemptLimitReached = $state(false);
	let attemptLimitTimer: ReturnType<typeof setTimeout> | null = null;
	let retakeMode = $state(false);
	let attemptLimit = $state<number | null>(null);
	let attemptsRemaining = $state<number | null>(null);
	let precheckSeq = 0;
	let showPermission = $state(false);
	let qrActive = $state(false);
	let livenessActive = $state(false);
	let showSuccess = $state(false);
	let showFailure = $state(false);
	let verifying = $state(false);
	let submitting = $state(false);
	let offline = $state(typeof navigator !== 'undefined' ? !navigator.onLine : false);
	const outbox = createOutboxController();
	let showQueued = $state(false);
	let queuedCode = $state('');
	let scanError = $state<string | null>(null);
	let rejectionReason = $state('');
	let resultStatus = $state<'present' | 'late'>('present');
	let scannedAt = $state('');
	let pendingLiveness = $state<LivenessEvidence | null>(null);
	let locatingGps = $state(false);
	let gpsAbortController: AbortController | null = $state(null);
	let gpsFix = $state<{ lat: number; lng: number; accuracy: number } | null>(null);
	let gpsStatus = $state<'locating' | 'high' | 'moderate' | 'low' | 'unavailable' | 'permission'>('locating');
	let gpsPermissionStatus = $state<'granted' | 'denied' | 'prompt' | 'unsupported'>('unsupported');
	let gpsDistanceMeters = $state<number | null>(null);
	let gpsError = $state<string | null>(null);
	let countdown = $state(0);
	let countdownTimerId: ReturnType<typeof setInterval> | null = null;

	const studentName = $derived(studentState.student?.firstName ?? 'Student');
	const studentNumber = $derived(studentState.student?.studentNumber ?? '');

	const clearCountdown = () => {
		if (countdownTimerId) clearInterval(countdownTimerId);
		countdownTimerId = null;
		countdown = 0;
	};

	// Success overlay owns its auto-dismiss timer. Done navigates away,
	// Stay keeps the receipt open (stops the timer) for screenshots, slow
	// readers, and switch control — Escape still dismisses via onOverlayKeydown.
	const dismissSuccess = () => {
		clearCountdown();
		showSuccess = false;
		void goto(Routes.DASHBOARD);
	};

	const stayOnSuccess = () => {
		clearCountdown();
	};

	const isNetworkError = (error: unknown): boolean =>
		error instanceof APIError && (error.code === 'network_error' || error.code === 'request_timeout');

	const ATTEMPT_LIMIT_REDIRECT_MS = 2500;

	// Update attempt state from an error response via the shared policy in
	// attempts.ts: metadata wins, legacy message suffix updates the count
	// only, and neither leaves last-known standing (never optimistically
	// decremented).
	const applyAttemptError = (error: unknown): void => {
		const update = attemptUpdateFromError(error);
		if (update?.limit !== undefined) attemptLimit = update.limit;
		if (update?.remaining !== undefined) attemptsRemaining = update.remaining;
	};

	// Defensive re-sync when the current response could not say whether an
	// attempt was consumed: a transport failure after the submit reached
	// the wire (or an offline-queue enqueue failure) leaves consumption
	// unknown. Precheck is strictly read-only, never creates attempts,
	// and a failed refresh keeps last-known. Serialized through the same
	// `precheckSeq` guard as the ID-step gate.
	const refreshAttemptState = async (): Promise<void> => {
		if (!session || !verifiedNumber) return;
		const seq = ++precheckSeq;
		try {
			const result = await precheckScan({
				sessionId: session.sessionId,
				studentNumber: verifiedNumber
			});
			if (seq !== precheckSeq) return;
			if (result.attendanceAttemptLimit !== undefined && result.attendanceAttemptLimit !== null) {
				attemptLimit = result.attendanceAttemptLimit;
			}
			if (result.attemptsRemaining !== null && result.attemptsRemaining !== undefined) {
				attemptsRemaining = result.attemptsRemaining;
			}
		} catch {
			// Refresh failure: keep last-known; never fabricate a count.
		}
	};

	const startAttemptLimitExhaustion = (message: string) => {
		attemptsRemaining = 0;
		attemptLimitReached = true;
		rejectionReason = message;
		showFailure = true;
		if (attemptLimitTimer) clearTimeout(attemptLimitTimer);
		attemptLimitTimer = setTimeout(() => {
			showFailure = false;
			attemptLimitReached = false;
			attemptLimitTimer = null;
			void goto(Routes.DASHBOARD);
		}, ATTEMPT_LIMIT_REDIRECT_MS);
	};

	onDestroy(() => {
		if (gpsAbortController) {
			try { gpsAbortController.abort(); } catch { /* ignore */ }
			gpsAbortController = null;
		}
		if (attemptLimitTimer) {
			clearTimeout(attemptLimitTimer);
			attemptLimitTimer = null;
		}
		clearCountdown();
		outbox.dispose();
	});

	onMount(() => {
		void initFaceModel();
		void queryPermissionStatus().then((s) => (gpsPermissionStatus = s));
		const codeParam = page.url.searchParams.get('code');
		if (codeParam) {
			void (async () => {
				if (!studentState.student && !studentState.loading) {
					await initStudent();
				}
				sessionCode = codeParam;
				void verifyCode(codeParam);
			})();
		} else if (!studentState.student && !studentState.loading) {
			void initStudent();
		}
		const handleOnline = () => {
			offline = false;
			void outbox.flushNow();
		};
		const handleOffline = () => {
			offline = true;
		};
		window.addEventListener('online', handleOnline);
		window.addEventListener('offline', handleOffline);
		// Service-worker Background Sync relay: a worker wake-up (e.g. after
		// a browser restart) asks open pages to run the authed drain.
		const handleWorkerMessage = (event: MessageEvent) => {
			if ((event.data as { type?: unknown } | null)?.type === 'FLUSH_OUTBOX') {
				void outbox.flushNow();
			}
		};
		if ('serviceWorker' in navigator) {
			navigator.serviceWorker.addEventListener('message', handleWorkerMessage);
		}
		void outbox.refresh().then(() => outbox.ensureBackgroundSync());
		if (navigator.onLine) void outbox.flushNow();
		return () => {
			window.removeEventListener('online', handleOnline);
			window.removeEventListener('offline', handleOffline);
			if ('serviceWorker' in navigator) {
				navigator.serviceWorker.removeEventListener('message', handleWorkerMessage);
			}
		};
	});

	const extractSessionCode = (input: string): string => {
		const trimmed = input.trim();
		try {
			const url = new URL(trimmed);
			const code = url.searchParams.get('code');
			if (code) return code.trim();
		} catch {
			// not an absolute URL
		}
		const match = trimmed.match(/[?&]code=([^&]+)/);
		if (match) {
			try {
				return decodeURIComponent(match[1]).trim();
			} catch {
				return match[1].trim();
			}
		}
		return trimmed;
	};

	// The session code is a short-lived credential. Once verified, drop it from
	// the address bar so it cannot leak through browser history, screenshots, or
	// a cross-origin Referer. `history.replaceState` keeps SvelteKit's router
	// state intact and does not trigger a navigation.
	const stripSessionCodeFromUrl = () => {
		if (typeof window === 'undefined') return;
		const url = new URL(window.location.href);
		if (!url.searchParams.has('code')) return;
		url.searchParams.delete('code');
		window.history.replaceState(
			window.history.state,
			'',
			`${url.pathname}${url.search}${url.hash}`
		);
	};

	const verifyCode = async (code: string) => {
		const normalizedCode = extractSessionCode(code);
		if (!normalizedCode || verifying) return;

		// Check if we're trying to scan a different session code than already verified
		if (session && sessionCode && sessionCode !== normalizedCode) {
			scanError = `Session changed from ${sessionCode} to ${normalizedCode}. Please restart your ID check.`;
			// Reset to entry step to force restart
			backToEntry();
			return;
		}

		verifying = true;
		scanError = null;
		try {
			const verifiedSession = await verifySessionCode(normalizedCode);
			sessionCode = normalizedCode;
			session = verifiedSession;
			// Authoritative attempt state from the verify response (Option A
			// contract): precheck re-reads it at the ID step, but the confirm
			// screen renders before that, so sync here instead of showing '—'.
			if (
				verifiedSession.attendanceAttemptLimit !== undefined &&
				verifiedSession.attendanceAttemptLimit !== null
			) {
				attemptLimit = verifiedSession.attendanceAttemptLimit;
			}
			if (
				verifiedSession.attemptsRemaining !== null &&
				verifiedSession.attemptsRemaining !== undefined
			) {
				attemptsRemaining = verifiedSession.attemptsRemaining;
			}
			void cacheSession({
				session_id: verifiedSession.sessionId,
				code: normalizedCode,
				course_code: verifiedSession.courseCode,
				course_name: verifiedSession.courseName,
				expires_at: verifiedSession.expiresAt,
				scheduled_start_time: verifiedSession.scheduledStartTime,
				scheduled_end_time: verifiedSession.scheduledEndTime,
				geofence: verifiedSession.geofence,
				geofenceEnabled: verifiedSession.geofenceEnabled,
				isRemote: verifiedSession.isRemote,
				attendance_attempt_limit: verifiedSession.attendanceAttemptLimit
			}).catch(() => undefined);
			showFailure = false;
			rejectionReason = '';
			precheckFailed = false;
			alreadyScannedStop = false;
			qrActive = false;
			if (!idNumber) idNumber = studentNumber;
			stripSessionCodeFromUrl();
			goToConfirm();
		} catch (error) {
			// Offline with a fresh cached config for this code: the session was
			// verified before the signal dropped, so the scan may proceed —
			// the server re-validates everything on sync. Precheck is a server
			// gate and cannot run offline, so it is skipped here.
			if (isNetworkError(error)) {
				const cached = await getCachedSession(normalizedCode).catch(() => null);
				if (cached) {
					sessionCode = normalizedCode;
					session = {
						sessionId: cached.session_id,
						courseCode: cached.course_code,
						courseName: cached.course_name,
						expiresAt: cached.expires_at,
						geofence: {
							...cached.geofence,
							uncertaintyCapMeters: cached.geofence.uncertaintyCapMeters ?? 50,
							gpsHardFloorMeters: ((): number => {
								const raw = cached.geofence.gpsHardFloorMeters;
								return typeof raw === 'number' && Number.isFinite(raw) ? raw : 1000;
							})(),
							gpsReviewAccuracyThreshold: ((): number => {
								const raw = cached.geofence.gpsReviewAccuracyThreshold;
								return typeof raw === 'number' && Number.isFinite(raw) ? raw : 100;
							})(),
						},
						geofenceEnabled: cached.geofenceEnabled,
						isRemote: cached.isRemote,
						// The immutable per-session cap survives the cache; the
						// remaining count does not (the server re-decides on
						// sync), so offline shows the limit without a count.
						attendanceAttemptLimit: cached.attendance_attempt_limit,
						scheduledStartTime: cached.scheduled_start_time ?? cached.expires_at,
						scheduledEndTime: cached.scheduled_end_time ?? cached.expires_at
					};
					showFailure = false;
					rejectionReason = '';
					precheckFailed = false;
					alreadyScannedStop = false;
					qrActive = false;
					if (!idNumber) idNumber = studentNumber;
					stripSessionCodeFromUrl();
					goToConfirm();
					return;
				}
			}
			// verify_code exhaustion: the counter was read, not incremented
			// (consumed=False), so the remaining count is genuinely 0.
			applyAttemptError(error);
			if (error instanceof APIError && error.code === 'attendance_attempt_limit_reached') {
				attemptsRemaining = 0;
				scanError = toScanMessage(error, 'Unable to verify the session code', 0);
			} else {
				scanError = toScanMessage(error, 'Unable to verify the session code', attemptsRemaining);
			}
		} finally {
			verifying = false;
		}
	};

	// D27 step-2 gate: enrollment + duplicate check before GPS/face run.
	// Flags (not raises) enrolled/already_scanned; hard-stops on both.
	// Offline skips the gate — the server re-validates on submit/sync.
	const checkId = async () => {
		if (!session || checkingId) return;
		const entered = idNumber.trim();
		if (!entered) {
			scanError = 'Enter your student ID number to continue.';
			return;
		}

		const seq = ++precheckSeq;
		checkingId = true;
		scanError = null;
		try {
			const result = await precheckScan({ sessionId: session.sessionId, studentNumber: entered });
			if (seq !== precheckSeq) return;
			if (!result.enrolled) {
				precheckFailed = true;
				rejectionReason = SCAN_ERROR_MESSAGES.not_enrolled;
				showFailure = true;
				return;
			}
			if (result.alreadyScanned && !result.retakeAvailable) {
				precheckFailed = true;
				alreadyScannedStop = true;
				rejectionReason = SCAN_ERROR_MESSAGES.duplicate_scan;
				showFailure = true;
				return;
			}
			if (result.retakeAvailable) {
				scanError = null;
				retakeMode = true;
			}
			attemptLimit = result.attendanceAttemptLimit ?? null;
			attemptsRemaining = result.attemptsRemaining ?? null;
			if (result.limitReached) {
				startAttemptLimitExhaustion(
					toScanMessage(
						new APIError('attendance_attempt_limit_reached', ''),
						SCAN_ERROR_MESSAGES.attendance_attempt_limit_reached,
						0
					)
				);
				return;
			}
			if (!isMockMode() && studentState.student?.faceEnrolled === false) {
				precheckFailed = true;
				rejectionReason = SCAN_ERROR_MESSAGES.face_not_enrolled;
				showFailure = true;
				return;
			}
			verifiedNumber = entered;
			verifiedName = result.studentName;
			if (geofenceRequired) {
				pendingLiveness = null;
				gpsFix = null;
				gpsStatus = 'locating';
				gpsDistanceMeters = null;
				gpsError = null;
				step = 'location';
				void requestGps();
			} else {
				startLiveness();
			}
		} catch (error) {
			if (seq !== precheckSeq) return;
			if (isNetworkError(error)) {
				// Offline: proceed without the gate; submit queues for sync.
				verifiedNumber = entered;
				if (geofenceRequired) {
					pendingLiveness = null;
					gpsFix = null;
					gpsStatus = 'locating';
					gpsDistanceMeters = null;
					gpsError = null;
					step = 'location';
					void requestGps();
				} else {
					startLiveness();
				}
				return;
			}
			scanError = toScanMessage(error, 'Unable to check your ID number');
		} finally {
			if (seq === precheckSeq) checkingId = false;
		}
	};

	const goToConfirm = () => {
		qrActive = false;
		livenessActive = false;
		showSuccess = false;
		showFailure = false;
		scanError = null;
		step = 'confirm';
	};

	const backToConfirm = () => {
		if (submitting) return;
		livenessActive = false;
		showFailure = false;
		rejectionReason = '';
		scanError = null;
		precheckFailed = false;
		alreadyScannedStop = false;
		pendingLiveness = null;
		locatingGps = false;
		gpsFix = null;
		gpsStatus = 'locating';
		gpsDistanceMeters = null;
		gpsError = null;
		step = 'confirm';
	};

	const startLiveness = () => {
		qrActive = false;
		showPermission = false;
		showSuccess = false;
		showFailure = false;
		showQueued = false;
		scannedAt = '';
		step = 'liveness';
		livenessActive = true;
	};

	const continueToLiveness = () => {
		if (gpsFix) startLiveness();
	};

	const backToEntry = () => {
		if (submitting) return;
		submitting = false;
		checkingId = false;
		verifying = false;
		clearCountdown();
		qrActive = false;
		livenessActive = false;
		showPermission = false;
		showSuccess = false;
		showFailure = false;
		precheckFailed = false;
		alreadyScannedStop = false;
		verifiedNumber = '';
		verifiedName = '';
		attemptLimit = null;
		attemptsRemaining = null;
		attemptLimitReached = false;
		if (attemptLimitTimer) {
			clearTimeout(attemptLimitTimer);
			attemptLimitTimer = null;
		}
		session = null;
		sessionCode = '';
		scanError = null;
		pendingLiveness = null;
		locatingGps = false;
		gpsFix = null;
		gpsStatus = 'locating';
		gpsDistanceMeters = null;
		gpsError = null;
		rejectionReason = '';
		scannedAt = '';
		showQueued = false;
		step = 'entry';
	};

	const retryLiveness = () => {
		showFailure = false;
		showQueued = false;
		rejectionReason = '';
		scanError = null;
		startLiveness();
	};

	const allowCamera = () => {
		showPermission = false;
		qrActive = true;
	};

	const goToDashboardFromLimit = () => {
		if (attemptLimitTimer) clearTimeout(attemptLimitTimer);
		attemptLimitTimer = null;
		showFailure = false;
		attemptLimitReached = false;
		void goto(Routes.DASHBOARD);
	};

	const goToHistory = () => {
		void goto(Routes.HISTORY);
	};

	const dismissAlreadyScanned = () => {
		showFailure = false;
		alreadyScannedStop = false;
		precheckFailed = false;
	};

	const retryPrecheck = () => {
		showFailure = false;
		precheckFailed = false;
	};

	// Escape closes whichever scan overlay is open, mirroring the visible button
	// on each so keyboard and pointer users get the same outcome. The success
	// overlay follows its own auto-dismiss path (clear the timer, return to the
	// dashboard) rather than dropping the student back at the entry step.
	// This window-level handler is the single Escape owner for all four overlays;
	// the dialogs use `use:trapFocus` for Tab containment and focus restore only,
	// so Escape is never handled twice.
	const onOverlayKeydown = (event: KeyboardEvent) => {
		if (event.key !== 'Escape') return;
		if (showPermission || showQueued || showFailure) {
			backToEntry();
		} else if (showSuccess) {
			dismissSuccess();
		}
	};

	const geofenceRequired = $derived(
		session !== null &&
			session.geofenceEnabled !== false &&
			session.isRemote !== true &&
			session.geofence.lat !== null &&
			session.geofence.lng !== null
	);

	// A location is "accepted" when a fix has been acquired and Continue is
	// enabled: either there is no classroom center to check against, or the
	// fix falls inside the geofence (including the uncertainty review band).
	// Defined once here so Retry visibility and the Continue gate can never
	// drift apart.
	const locationAccepted = $derived(
		gpsFix !== null &&
			!locatingGps &&
			(session === null ||
				session.geofence.lat === null ||
				session.geofence.lng === null ||
				isWithinGeofenceWithUncertainty(
					gpsFix.lat,
					gpsFix.lng,
					session.geofence.lat as number,
					session.geofence.lng as number,
					session.geofence.radius,
					gpsFix.accuracy,
					session.geofence.uncertaintyCapMeters
				))
	);

	const requestGps = async () => {
		if (!session) return;
		// Cancel any in-flight acquisition before starting a new one.
		if (gpsAbortController) {
			try { gpsAbortController.abort(); } catch { /* ignore */ }
			gpsAbortController = null;
		}
		const controller = new AbortController();
		gpsAbortController = controller;
		locatingGps = true;
		gpsFix = null;
		gpsError = null;
		gpsDistanceMeters = null;
		gpsStatus = 'locating';
		try {
			const { fix, distanceMeters, status } = await acquireGpsFix(session, controller.signal);
			gpsFix = fix;
			gpsDistanceMeters = distanceMeters;
			gpsStatus = status;
		} catch (e) {
			if (controller.signal.aborted) {
				// Cancelled by user/unmount: leave state clean, no error.
				gpsStatus = 'locating';
				gpsError = null;
				return;
			}
			if (e instanceof APIError) {
				if (e.code === 'location_permission_denied') gpsStatus = 'permission';
				else if (e.code === 'location_timeout') gpsStatus = 'unavailable';
				else if (e.code === 'location_unavailable') gpsStatus = 'unavailable';
				else if (e.code === 'location_unsupported') gpsStatus = 'unavailable';
				else gpsStatus = 'unavailable';
				gpsError = e.message;
			} else {
				gpsStatus = 'unavailable';
				gpsError = e instanceof Error ? e.message : 'Unable to get your location.';
			}
		} finally {
			locatingGps = false;
			gpsAbortController = null;
		}
	};

	const cancelGps = () => {
		if (gpsAbortController) {
			try { gpsAbortController.abort(); } catch { /* ignore */ }
		}
	};

	const doSubmit = async (gps: { lat: number; lng: number; accuracy: number } | null) => {
		if (submitting || !session || !pendingLiveness) return;
		const livenessEvidence = pendingLiveness;
		// Prefer the precheck-verified number; fall back to the profile when
		// the gate was skipped offline.
		const submitNumber = verifiedNumber || studentNumber;
		if (!submitNumber) {
			rejectionReason = 'Student profile is unavailable. Reload and try again.';
			showFailure = true;
			return;
		}

		// Generate idempotency key and capture timestamp once per attempt (shared
		// between live POST and offline replay) so a queued scan keeps its
		// capture-time device timestamp instead of the enqueue/retry time.
		const idempotencyKey = newQueueId();
		const scanTimestamp = new Date().toISOString();

		livenessActive = false;
		submitting = true;
		showSuccess = false;
		showFailure = false;
		showQueued = false;
		scanError = null;

		let reachedSubmit = false;
		try {
			// Mirror the backend fallback (AttendanceService.submit_scan treats
			// a non-positive hard floor as 1000 m) so client gating never
			// disagrees with the server.
			const rawHardFloor = session?.geofence?.gpsHardFloorMeters;
			const effectiveHardFloor =
				Number.isFinite(rawHardFloor) && (rawHardFloor as number) > 0
					? (rawHardFloor as number)
					: 1000;
			if (gps && gps.accuracy > effectiveHardFloor) {
				rejectionReason = toScanMessage(
					new APIError('gps_accuracy_too_low', ''),
					'Unable to submit the attendance scan'
				);
				showFailure = true;
				return;
			}

			if (geofenceRequired && gps) {
				if (
					!isWithinGeofenceWithUncertainty(
						gps.lat,
						gps.lng,
						session.geofence.lat as number,
						session.geofence.lng as number,
						session.geofence.radius,
						gps.accuracy,
						session.geofence.uncertaintyCapMeters
					)
				) {
					throw new APIError('outside_geofence', 'You are outside the attendance geofence. Move closer to the classroom and try again.');
				}
			}

			reachedSubmit = true;
			const result = await submitAttendanceScan({
				sessionId: session.sessionId,
				studentNumber: submitNumber,
				gps,
				livenessEvidence,
				liveFaceImage: livenessEvidence.faceImage,
				scannedAt: scanTimestamp,
				idempotencyKey,
			});

			// Authoritative post-consumption attempt state straight from the
			// response (Option A contract). A 200 `rejected` outcome consumes
			// an attempt while still being retakeable, so the success path
			// syncs too — no follow-up precheck needed.
			if (
				result.attendanceAttemptLimit !== undefined &&
				result.attendanceAttemptLimit !== null
			) {
				attemptLimit = result.attendanceAttemptLimit;
			}
			if (result.attemptsRemaining !== null && result.attemptsRemaining !== undefined) {
				attemptsRemaining = result.attemptsRemaining;
			}

			if (result.status === 'rejected') {
				rejectionReason = 'This attendance was submitted outside the permitted time window. Check the attendance schedule with your professor.';
				showFailure = true;
				return;
			}

			resultStatus = result.status === 'pending' ? 'present' : result.status;
			scannedAt = result.scannedAt;
			showSuccess = true;
			clearCountdown();
			countdown = 3;
			countdownTimerId = setInterval(() => {
				countdown -= 1;
				if (countdown <= 0) {
					dismissSuccess();
				}
			}, 1000);
		} catch (error) {
			if (reachedSubmit && session && isNetworkError(error)) {
				try {
					await queue.enqueue({
						type: 'attendance_scan',
						payload: {
							sessionId: session.sessionId,
							sessionCode,
							studentNumber: submitNumber,
							gps,
							livenessEvidence,
							liveFaceImage: livenessEvidence.faceImage,
							scannedAt: scanTimestamp,
							idempotencyKey
						}
					});
					await outbox.refresh();
					livenessActive = false;
					showQueued = true;
					queuedCode = sessionCode;
					// The submit may have reached the server before the signal
					// dropped — the queue will replay it. Re-sync the attempt
					// count from the read-only precheck; offline it is a no-op.
					void refreshAttemptState();
				} catch (err) {
					if (err instanceof APIError && err.code === 'attendance_attempt_limit_reached') {
						applyAttemptError(err);
						startAttemptLimitExhaustion(
							toScanMessage(err, 'Unable to submit the attendance scan', 0)
						);
						return;
					}
					// Queue-enqueue failed after a network submit attempt.
					// Whether the server consumed the attempt is unknown, so
					// take any metadata the error carries and re-sync from the
					// read-only precheck — never guess with a local decrement.
					applyAttemptError(err);
					rejectionReason = toScanMessage(err, 'Unable to submit the attendance scan', attemptsRemaining);
					showFailure = true;
					void refreshAttemptState();
				}
			} else {
				if (error instanceof APIError && error.code === 'attendance_attempt_limit_reached') {
					applyAttemptError(error);
					startAttemptLimitExhaustion(
						toScanMessage(error, 'Unable to submit the attendance scan', 0)
					);
					return;
				}
				// Metadata present → authoritative; message suffix → legacy
				// fallback; neither → keep last-known. On a modern backend a
				// metadata-absent rejection is pre-increment by contract, so
				// nothing was consumed and last-known stays accurate.
				applyAttemptError(error);
				rejectionReason = toScanMessage(error, 'Unable to submit the attendance scan', attemptsRemaining);
				showFailure = true;
			}
		} finally {
			submitting = false;
		}
	};

	const handleLivenessComplete = async (livenessEvidence: LivenessEvidence) => {
		if (submitting) return;
		if (!session) {
			rejectionReason = 'Verify the session before starting face liveness';
			showFailure = true;
			return;
		}
		// A scan cannot be validated without a captured face frame; surface a
		// clear, retryable error instead of submitting a payload the backend
		// will reject as 422 validation_error.
		if (!livenessEvidence.faceImage) {
			rejectionReason = 'Could not capture your face image. Try again in good lighting.';
			showFailure = true;
			return;
		}
		pendingLiveness = livenessEvidence;
		livenessActive = false;

		const submitNumber = verifiedNumber || studentNumber;
		if (!submitNumber) {
			rejectionReason = 'Student profile is unavailable. Reload and try again.';
			showFailure = true;
			return;
		}

		const gps = geofenceRequired ? gpsFix : null;
		await doSubmit(gps);
	};

	const toggleQr = () => {
		if (!qrActive) showPermission = true;
		else qrActive = false;
	};
</script>

<div class="scan">
	<ScanQueueBanner
		offline={offline}
		pendingCount={outbox.pendingCount}
		rejectedItems={outbox.rejectedItems}
		flushing={outbox.flushing}
		mockMode={isMockMode()}
		onFlush={() => void outbox.flushNow()}
		onRetry={(id) => void outbox.retryRejected(id)}
		onDiscard={(id) => void outbox.discardRejected(id)}
	/>

	{#if scanError && step !== 'confirm'}
		<p class="error" role="alert">{scanError}</p>
	{/if}

	{#if step === 'entry'}
		<ScanEntryStep
			bind:sessionCode
			qrActive={qrActive}
			verifying={verifying}
			onToggleQr={toggleQr}
			onVerify={verifyCode}
			onError={(message) => (scanError = message)}
			onBack={() => goto(Routes.DASHBOARD)}
		/>
	{:else if step === 'confirm'}
		<SessionConfirmation
			session={session}
			verifying={verifying}
			checkingId={checkingId}
			attemptLimit={attemptLimit}
			attemptsRemaining={attemptsRemaining}
			idNumber={idNumber}
			retakeMode={retakeMode}
			scanError={scanError}
			onConfirm={() => void checkId()}
			onBack={backToEntry}
		/>
	{:else if step === 'location'}
		<LocationCheckCard
			session={session}
			gpsPermissionStatus={gpsPermissionStatus}
			locatingGps={locatingGps}
			gpsStatus={gpsStatus}
			gpsError={gpsError}
			gpsFix={gpsFix}
			gpsDistanceMeters={gpsDistanceMeters}
			locationAccepted={locationAccepted}
			scanError={scanError}
			submitting={submitting}
			onBack={backToConfirm}
			onCancel={cancelGps}
			onRetry={() => void requestGps()}
			onContinue={continueToLiveness}
		/>
	{:else}
		<LivenessStep
			livenessActive={livenessActive}
			submitting={submitting}
			onComplete={handleLivenessComplete}
			onBack={backToConfirm}
		/>
	{/if}

	<CameraPermissionDialog open={showPermission} onAllow={allowCamera} onDecline={backToEntry} />

	<ScanResultOverlays
		showSuccess={showSuccess}
		showQueued={showQueued}
		showFailure={showFailure}
		studentName={studentName}
		session={session}
		resultStatus={resultStatus}
		scannedAt={scannedAt}
		countdown={countdown}
		queuedCode={queuedCode}
		rejectionReason={rejectionReason}
		attemptLimitReached={attemptLimitReached}
		alreadyScannedStop={alreadyScannedStop}
		precheckFailed={precheckFailed}
		onDismissSuccess={dismissSuccess}
		onStayOnSuccess={stayOnSuccess}
		onBackToEntry={backToEntry}
		onGoToDashboard={goToDashboardFromLimit}
		onViewHistory={goToHistory}
		onDismissAlreadyScanned={dismissAlreadyScanned}
		onRetryPrecheck={retryPrecheck}
		onRetryLiveness={retryLiveness}
	/>

</div>

<svelte:window onkeydown={onOverlayKeydown} />

<style>
	.scan {
		display: flex;
		flex-direction: column;
	}

	.error {
		color: var(--danger-strong, var(--danger));
		background: var(--danger-bg);
		border: 1px solid var(--danger);
		border-radius: 8px;
		padding: 0.625rem 1rem;
		margin: 0.75rem 0 0;
		font-size: 0.875rem;
		line-height: 1.4;
	}

	:global(.scan button:focus-visible),
	:global(.scan input:focus-visible) {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
</style>
