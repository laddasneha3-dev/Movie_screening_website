import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  Bell,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  KeyRound,
  Link2,
  Lock,
  LogOut,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  ScanLine,
  Search,
  ShieldAlert,
  Table,
  Trash2,
  Upload,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { DEFAULT_SCREENING } from '../defaults';
import {
  getAccessToken,
  googleSignInBasic,
  googleSignInWithSheets,
  initAuth,
  logoutGoogle,
  OWNER_ADMIN_EMAIL,
} from '../firebase';
import type {
  AdminMemberRecord,
  AdminNotification,
  AdminSettingsConfig,
  CheckInResult,
  OrganizerBookingRecord,
  OrganizerStateResponse,
  ScreeningConfig,
  TeamCodeRecord,
} from '../types';
import {
  copyDatabaseForGoogleSheets,
  exportBookingsToGoogleSheetsCsv,
  exportDatabaseToExcel,
} from '../utils/exportUtils';
import {
  checkAdminStatus,
  checkInTicketCloud,
  computeOrganizerStats,
  decideCloudBooking,
  deleteTeamCode,
  ensureOwnerBootstrap,
  fetchAdminSettings,
  fetchBookingPaymentProof,
  listAdminMembers,
  listTeamCodes,
  revokeAdminMember,
  saveAdminSettings,
  saveScreeningConfigCloud,
  subscribeAdminBookings,
  subscribePublicScreening,
  unlockTeamMemberWithSecretCode,
  upsertTeamCode,
} from '../utils/firestoreService';
import {
  createLiveGoogleSheet,
  GOOGLE_APPS_SCRIPT_SNIPPET,
  inspectSpreadsheetMetadata,
  syncBookingsToGoogleSheet,
} from '../utils/googleSheetsSync';
import { decodeQrFromImageFile, fileToOptimizedDataUrl } from '../utils/imageUtils';

export type AdminTabKey =
  | 'database'
  | 'scanner'
  | 'payment-qr'
  | 'movie'
  | 'labels'
  | 'team-codes';

interface OrganizerStudioProps {
  onScreeningUpdated: () => void;
  onBackToStorefront?: () => void;
  defaultTab?: AdminTabKey;
}

export const OrganizerStudio: React.FC<OrganizerStudioProps> = ({
  onScreeningUpdated,
  onBackToStorefront,
  defaultTab = 'database',
}) => {
  // Firebase Auth & RBAC state
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [sheetsToken, setSheetsToken] = useState<string | null>(() => getAccessToken());
  const [isAdmin, setIsAdmin] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [adminMember, setAdminMember] = useState<AdminMemberRecord | null>(null);
  const [secretCodeInput, setSecretCodeInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  // Live Firestore Data
  const [screening, setScreening] = useState<ScreeningConfig>(DEFAULT_SCREENING);
  const [bookings, setBookings] = useState<OrganizerBookingRecord[]>([]);
  const [draft, setDraft] = useState<ScreeningConfig>(DEFAULT_SCREENING);
  const [draftDirty, setDraftDirty] = useState(false);

  // Google Sheets & Apps Script Webhook State
  const [adminSettings, setAdminSettings] = useState<AdminSettingsConfig>({
    spreadsheetId: '',
    spreadsheetTitle: '',
    spreadsheetUrl: '',
    sheetTabName: 'Registrations',
    autoSyncSheets: false,
    googleSheetWebhookUrl: '',
    updatedAt: '',
  });
  const [sheetLinkInput, setSheetLinkInput] = useState('');
  const [sheetsBusy, setSheetsBusy] = useState(false);
  const [sheetsStatusMsg, setSheetsStatusMsg] = useState<string | null>(null);
  const [sheetsError, setSheetsError] = useState<string | null>(null);
  const [confirmSyncModalOpen, setConfirmSyncModalOpen] = useState(false);
  const [webhookModalOpen, setWebhookModalOpen] = useState(false);
  const [webhookDraft, setWebhookDraft] = useState('');
  const [copiedScript, setCopiedScript] = useState(false);

  // Team Codes & Admin Members State (Owner Only)
  const [teamCodes, setTeamCodes] = useState<TeamCodeRecord[]>([]);
  const [adminMembers, setAdminMembers] = useState<AdminMemberRecord[]>([]);
  const [newTeamCode, setNewTeamCode] = useState('');
  const [newTeamLabel, setNewTeamLabel] = useState('');
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // UI & Tabs State
  const [activeTab, setActiveTab] = useState<AdminTabKey>(defaultTab);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedBookingId, setExpandedBookingId] = useState<string | null>(null);
  const [inspectingBooking, setInspectingBooking] = useState<OrganizerBookingRecord | null>(null);
  const [proofLoading, setProofLoading] = useState(false);
  const [copiedSheets, setCopiedSheets] = useState(false);
  const [notifications, setNotifications] = useState<AdminNotification[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Scanner state
  const [scanInput, setScanInput] = useState('');
  const [checkInResult, setCheckInResult] = useState<CheckInResult | null>(null);
  const [checkingIn, setCheckingIn] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const knownBookingIdsRef = useRef<Set<string>>(new Set());
  const initialSnapshotDoneRef = useRef(false);
  const bootstrappedRef = useRef(false);
  const draftDirtyRef = useRef(false);
  const playNotificationChimeRef = useRef<() => void>(() => {});

  useEffect(() => {
    draftDirtyRef.current = draftDirty;
  }, [draftDirty]);

  useEffect(() => {
    setActiveTab(defaultTab);
  }, [defaultTab]);

  const stats = useMemo(() => computeOrganizerStats(bookings, screening), [bookings, screening]);

  const orgState: OrganizerStateResponse = useMemo(
    () => ({
      screening,
      bookings,
      stats,
    }),
    [screening, bookings, stats]
  );

  const playNotificationChime = useCallback(() => {
    if (!soundEnabled) return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1174.66, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
    } catch {
      // Ignore audio errors if blocked by browser policy
    }
  }, [soundEnabled]);

  useEffect(() => {
    playNotificationChimeRef.current = playNotificationChime;
  }, [playNotificationChime]);

  // Monitor Firebase Auth Readiness & Admin Role
  useEffect(() => {
    const unsub = initAuth(async (user, accessToken) => {
      setFirebaseUser(user);
      setSheetsToken(accessToken || getAccessToken());
      if (!user) {
        setIsAdmin(false);
        setIsOwner(false);
        setAdminMember(null);
        setAuthReady(true);
        return;
      }
      const status = await checkAdminStatus(user);
      setIsAdmin(status.isAdmin);
      setIsOwner(status.isOwner);
      setAdminMember(status.member);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // Subscribe to public screening & admin bookings once authorized (primitive deps only)
  const firebaseUid = firebaseUser?.uid || null;

  const refreshOwnerMetadata = useCallback(async () => {
    if (!isOwner) return;
    const [codes, members] = await Promise.all([listTeamCodes(), listAdminMembers()]);
    setTeamCodes(codes);
    setAdminMembers(members);
  }, [isOwner]);

  useEffect(() => {
    if (!authReady || !firebaseUid || !isAdmin) return;

    const unsubScreening = subscribePublicScreening(({ screening: liveScreening }) => {
      setScreening(liveScreening);
      if (!draftDirtyRef.current) {
        setDraft(liveScreening);
      }
    });

    const unsubBookings = subscribeAdminBookings((items) => {
      setBookings(items);

      if (!initialSnapshotDoneRef.current) {
        initialSnapshotDoneRef.current = true;
        items.forEach((b) => knownBookingIdsRef.current.add(b.id));
        if (isOwner && !bootstrappedRef.current) {
          bootstrappedRef.current = true;
          void ensureOwnerBootstrap(items).then(() => {
            void refreshOwnerMetadata();
          });
        } else if (isOwner) {
          void refreshOwnerMetadata();
        }
      } else {
        const newlySubmitted = items.filter(
          (b) => !knownBookingIdsRef.current.has(b.id) && b.status === 'pending_review'
        );
        items.forEach((b) => knownBookingIdsRef.current.add(b.id));
        if (newlySubmitted.length > 0) {
          playNotificationChimeRef.current();
          setNotifications((prev) => {
            const added: AdminNotification[] = newlySubmitted.map((b) => ({
              id: `notif-${Date.now()}-${b.id}`,
              bookingId: b.id,
              guestName: b.guestName,
              registerNumber: b.registerNumber,
              ticketCount: b.ticketCount,
              totalAmount: b.totalAmount,
              currencySymbol: b.currencySymbol,
              upiReference: b.upiReference,
              createdAt: b.createdAt,
            }));
            return [...added, ...prev].slice(0, 8);
          });
        }
      }
    });

    void fetchAdminSettings().then((s) => {
      setAdminSettings(s);
      setWebhookDraft(s.googleSheetWebhookUrl || '');
      if (s.googleSheetWebhookUrl) {
        fetch('/api/sheets-webhook/configure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ webhookUrl: s.googleSheetWebhookUrl }),
        }).catch(() => {});
      }
    });

    return () => {
      unsubScreening();
      unsubBookings();
    };
  }, [authReady, firebaseUid, isAdmin, isOwner, refreshOwnerMetadata]);

  // Auto-sync live Google Sheet when enabled & signed in with Sheets token
  useEffect(() => {
    if (
      !isAdmin ||
      !sheetsToken ||
      !adminSettings.autoSyncSheets ||
      !adminSettings.spreadsheetId ||
      bookings.length === 0
    ) {
      return;
    }
    const timer = setTimeout(() => {
      void syncBookingsToGoogleSheet(
        sheetsToken,
        adminSettings.spreadsheetId,
        adminSettings.sheetTabName,
        bookings,
        screening,
        stats
      )
        .then((rowCount) => {
          setSheetsStatusMsg(
            `Live Google Sheet synced (${rowCount} ticket rows) · ${new Date().toLocaleTimeString()}`
          );
          setSheetsError(null);
        })
        .catch(() => {
          // Silent retry on next update; manual Sync button shows explicit errors
        });
    }, 1200);
    return () => clearTimeout(timer);
  }, [
    isAdmin,
    sheetsToken,
    adminSettings.autoSyncSheets,
    adminSettings.spreadsheetId,
    adminSettings.sheetTabName,
    bookings,
    screening,
    stats,
  ]);

  const stopCamera = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  const handleGoogleSignIn = async () => {
    setAuthLoading(true);
    setAuthError(null);
    try {
      const { user, accessToken } = await googleSignInWithSheets();
      setFirebaseUser(user);
      setSheetsToken(accessToken);
      const status = await checkAdminStatus(user);
      if (status.isAdmin) {
        setIsAdmin(true);
        setIsOwner(status.isOwner);
        setAdminMember(status.member);
      } else {
        setAuthError(
          `Signed in as ${user.email}. Enter one of the 3 team secret codes below to unlock Admin access.`
        );
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleUnlockWithSecretCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!secretCodeInput.trim()) {
      setAuthError('Enter a team secret code.');
      return;
    }
    setAuthLoading(true);
    setAuthError(null);
    try {
      let user = firebaseUser;
      if (!user) {
        user = await googleSignInBasic();
        setFirebaseUser(user);
      }
      const status = await checkAdminStatus(user);
      if (status.isAdmin) {
        setIsAdmin(true);
        setIsOwner(status.isOwner);
        setAdminMember(status.member);
        setSecretCodeInput('');
        return;
      }
      const member = await unlockTeamMemberWithSecretCode(user, secretCodeInput);
      setIsAdmin(true);
      setIsOwner(false);
      setAdminMember(member);
      setSecretCodeInput('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not verify secret code.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleConnectGoogleSheets = async () => {
    setSheetsBusy(true);
    setSheetsError(null);
    try {
      const { user, accessToken } = await googleSignInWithSheets();
      setFirebaseUser(user);
      setSheetsToken(accessToken);
      setSheetsStatusMsg(`Connected to Google Sheets as ${user.email}.`);
    } catch (err) {
      setSheetsError(err instanceof Error ? err.message : 'Could not connect Google Sheets.');
    } finally {
      setSheetsBusy(false);
    }
  };

  const handleLogout = async () => {
    stopCamera();
    await logoutGoogle();
    setFirebaseUser(null);
    setSheetsToken(null);
    setIsAdmin(false);
    setIsOwner(false);
    setAdminMember(null);
  };

  const handleInspectBooking = async (booking: OrganizerBookingRecord) => {
    setInspectingBooking(booking);
    if (!booking.paymentScreenshot) {
      setProofLoading(true);
      try {
        const screenshot = await fetchBookingPaymentProof(booking.id);
        setInspectingBooking((prev) =>
          prev && prev.id === booking.id ? { ...prev, paymentScreenshot: screenshot } : prev
        );
      } finally {
        setProofLoading(false);
      }
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMessage(null);
    try {
      const saved = await saveScreeningConfigCloud(draft, bookings);
      setScreening(saved);
      setDraft(saved);
      setDraftDirty(false);
      setSaveMessage('Saved to cloud database and published live.');
      onScreeningUpdated();
    } catch (err) {
      setSaveMessage(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = async () => {
    setSaving(true);
    setSaveMessage(null);
    try {
      const restored: ScreeningConfig = {
        ...DEFAULT_SCREENING,
        paymentQrImage: screening.paymentQrImage,
        upiId: screening.upiId,
      };
      const saved = await saveScreeningConfigCloud(restored, bookings);
      setScreening(saved);
      setDraft(saved);
      setDraftDirty(false);
      setSaveMessage('Restored default Jyothi Auditorium Home Alone (1990) settings.');
      onScreeningUpdated();
    } finally {
      setSaving(false);
    }
  };

  const handleUploadPaymentQr = async (file: File) => {
    const dataUrl = await fileToOptimizedDataUrl(file, {
      maxDimension: 900,
      preserveSharpness: true,
    });
    setDraft({ ...draft, paymentQrImage: dataUrl });
    setDraftDirty(true);
    setSaveMessage('Payment QR loaded. Click Save Payment QR & Pricing to publish.');
  };

  const handleUploadPoster = async (file: File) => {
    const dataUrl = await fileToOptimizedDataUrl(file, { maxDimension: 1200 });
    setDraft({ ...draft, posterUrl: dataUrl });
    setDraftDirty(true);
    setSaveMessage('Movie poster updated. Click Save & Publish Movie Details.');
  };

  const handleUploadVenueBanner = async (file: File) => {
    const dataUrl = await fileToOptimizedDataUrl(file, { maxDimension: 1200 });
    setDraft({ ...draft, venueBannerUrl: dataUrl });
    setDraftDirty(true);
    setSaveMessage('Venue banner updated. Click Save & Publish Movie Details.');
  };

  const handleBookingDecision = async (
    booking: OrganizerBookingRecord,
    action: 'approve' | 'revoke' | 'reset_admit',
    ticketId?: string
  ) => {
    const updated = await decideCloudBooking({
      booking,
      action,
      ticketId,
      reviewerEmail: firebaseUser?.email || adminMember?.teamLabel || 'Admin',
      screening,
      allBookings: bookings,
    });
    onScreeningUpdated();
    if (inspectingBooking?.id === booking.id) {
      setInspectingBooking({
        ...updated,
        paymentScreenshot: inspectingBooking.paymentScreenshot,
      });
    }
  };

  const submitCheckIn = useCallback(
    async (payload: string) => {
      if (!payload.trim()) return;
      setCheckingIn(true);
      try {
        const result = await checkInTicketCloud({
          payload,
          bookings,
          scannerEmail: firebaseUser?.email || adminMember?.teamLabel || 'Gate Scanner',
        });
        setCheckInResult(result);
        onScreeningUpdated();
      } finally {
        setCheckingIn(false);
      }
    },
    [bookings, firebaseUser?.email, adminMember?.teamLabel, onScreeningUpdated]
  );

  const startCameraScanner = async () => {
    setCameraError(null);
    setCheckInResult(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      setCameraActive(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play();
        }
      });

      const scanFrame = () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(imgData.data, imgData.width, imgData.height);
            if (code && code.data) {
              stopCamera();
              setScanInput(code.data);
              void submitCheckIn(code.data);
              return;
            }
          }
        }
        if (streamRef.current) {
          rafRef.current = requestAnimationFrame(scanFrame);
        }
      };
      rafRef.current = requestAnimationFrame(scanFrame);
    } catch {
      setCameraError(
        'Camera access denied or unavailable. Upload a QR image or enter Pass Code below.'
      );
    }
  };

  const handleScanUploadedQrImage = async (file: File) => {
    setCameraError(null);
    const decoded = await decodeQrFromImageFile(file);
    if (!decoded) {
      setCheckInResult({
        valid: false,
        outcome: 'invalid',
        message: 'Could not detect a QR code in the uploaded image.',
      });
      return;
    }
    setScanInput(decoded);
    await submitCheckIn(decoded);
  };

  // Google Sheets Actions
  const handleCreateGoogleSheet = async () => {
    if (!sheetsToken) {
      await handleConnectGoogleSheets();
      return;
    }
    setSheetsBusy(true);
    setSheetsError(null);
    try {
      const meta = await createLiveGoogleSheet(sheetsToken, screening, bookings, stats);
      const saved = await saveAdminSettings({
        spreadsheetId: meta.spreadsheetId,
        spreadsheetTitle: meta.spreadsheetTitle,
        spreadsheetUrl: meta.spreadsheetUrl,
        sheetTabName: meta.sheetTabName,
        autoSyncSheets: true,
      });
      setAdminSettings(saved);
      setSheetsStatusMsg(`Created "${meta.spreadsheetTitle}" and enabled live sync.`);
    } catch (err) {
      setSheetsError(err instanceof Error ? err.message : 'Failed to create Google Sheet.');
    } finally {
      setSheetsBusy(false);
    }
  };

  const handleLinkExistingSheet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sheetsToken) {
      setSheetsError('Click "Connect Google Sheets" first to authorize spreadsheet access.');
      return;
    }
    setSheetsBusy(true);
    setSheetsError(null);
    try {
      const meta = await inspectSpreadsheetMetadata(sheetsToken, sheetLinkInput);
      const saved = await saveAdminSettings({
        spreadsheetId: meta.spreadsheetId,
        spreadsheetTitle: meta.spreadsheetTitle,
        spreadsheetUrl: meta.spreadsheetUrl,
        sheetTabName: meta.sheetTabName,
      });
      setAdminSettings(saved);
      setSheetLinkInput('');
      setSheetsStatusMsg(
        `Linked "${meta.spreadsheetTitle}" (Tab: ${meta.sheetTabName}). Click Sync All Rows Now when ready.`
      );
    } catch (err) {
      setSheetsError(err instanceof Error ? err.message : 'Could not link spreadsheet.');
    } finally {
      setSheetsBusy(false);
    }
  };

  const handleConfirmedSheetSync = async () => {
    setConfirmSyncModalOpen(false);
    if (!sheetsToken || !adminSettings.spreadsheetId) return;
    setSheetsBusy(true);
    setSheetsError(null);
    try {
      const rowCount = await syncBookingsToGoogleSheet(
        sheetsToken,
        adminSettings.spreadsheetId,
        adminSettings.sheetTabName,
        bookings,
        screening,
        stats
      );
      setSheetsStatusMsg(
        `Synced ${rowCount} ticket row(s) to "${adminSettings.spreadsheetTitle || 'Google Sheet'}" at ${new Date().toLocaleTimeString()}.`
      );
    } catch (err) {
      setSheetsError(err instanceof Error ? err.message : 'Google Sheet sync failed.');
    } finally {
      setSheetsBusy(false);
    }
  };

  const handleToggleAutoSync = async (enabled: boolean) => {
    const saved = await saveAdminSettings({ autoSyncSheets: enabled });
    setAdminSettings(saved);
  };

  const handleSaveWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setSheetsBusy(true);
    setSheetsError(null);
    try {
      const saved = await saveAdminSettings({ googleSheetWebhookUrl: webhookDraft.trim() });
      setAdminSettings(saved);
      setWebhookModalOpen(false);
      setSheetsStatusMsg(
        saved.googleSheetWebhookUrl
          ? '24/7 Google Apps Script webhook saved — every new registration will auto-append.'
          : '24/7 webhook cleared.'
      );
    } catch (err) {
      setSheetsError(err instanceof Error ? err.message : 'Could not save webhook.');
    } finally {
      setSheetsBusy(false);
    }
  };

  const handleAddTeamCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTeamCode.trim()) return;
    await upsertTeamCode({
      code: newTeamCode,
      label: newTeamLabel || 'Team Member Access',
      active: true,
    });
    setNewTeamCode('');
    setNewTeamLabel('');
    await refreshOwnerMetadata();
  };

  const handleCopyForGoogleSheets = async () => {
    await copyDatabaseForGoogleSheets(orgState);
    setCopiedSheets(true);
    setTimeout(() => setCopiedSheets(false), 3000);
  };

  const totalTicketRowCount = useMemo(
    () => bookings.reduce((sum, b) => sum + Math.max(1, b.tickets?.length || b.ticketCount), 0),
    [bookings]
  );

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredBookings = bookings.filter((b) => {
    const matchesStatus = statusFilter === 'all' ? true : b.status === statusFilter;
    if (!matchesStatus) return false;
    if (!normalizedSearch) return true;
    return (
      b.guestName.toLowerCase().includes(normalizedSearch) ||
      (b.registerNumber && b.registerNumber.toLowerCase().includes(normalizedSearch)) ||
      b.guestEmail.toLowerCase().includes(normalizedSearch) ||
      b.guestPhone.toLowerCase().includes(normalizedSearch) ||
      b.id.toLowerCase().includes(normalizedSearch) ||
      b.passCode.toLowerCase().includes(normalizedSearch) ||
      b.participants.some(
        (p) =>
          p.fullName.toLowerCase().includes(normalizedSearch) ||
          p.registerNumber.toLowerCase().includes(normalizedSearch) ||
          p.email.toLowerCase().includes(normalizedSearch) ||
          p.phone.toLowerCase().includes(normalizedSearch)
      ) ||
      b.tickets.some(
        (t) =>
          t.passCode.toLowerCase().includes(normalizedSearch) ||
          t.participantName.toLowerCase().includes(normalizedSearch) ||
          t.participantRegisterNumber.toLowerCase().includes(normalizedSearch)
      )
    );
  });

  return (
    <section id="organizer" className="py-12 md:py-16 bg-[#F5F1E8] min-h-[70vh]">
      <div className="max-w-5xl mx-auto px-6">
        {onBackToStorefront && (
          <div className="mb-6">
            <button
              type="button"
              onClick={() => {
                stopCamera();
                onBackToStorefront();
              }}
              className="inline-flex items-center gap-2 text-xs font-medium text-[#57534E] hover:text-[#171513]"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Public Screening Page</span>
            </button>
          </div>
        )}

        {!authReady ? (
          <div className="bg-white border border-[#DFD7C8] rounded-xl p-8 max-w-xl mx-auto text-center text-sm text-[#6E675F]">
            Checking cloud admin authentication...
          </div>
        ) : !isAdmin ? (
          <div className="bg-white border border-[#DFD7C8] rounded-xl p-6 md:p-10 max-w-2xl mx-auto space-y-8">
            <div>
              <p className="text-xs uppercase tracking-widest text-[#6E675F]">
                Cloud Admin &amp; Team Gate Access
              </p>
              <h2 className="text-3xl font-display font-semibold text-[#171513] mt-1">
                Sign In to Box Office Administration
              </h2>
              <p className="text-sm text-[#57534E] mt-2 leading-relaxed">
                Access real-time cloud bookings, approve or revoke payment proofs, manage live Google Sheets sync, edit event details, and scan single-use QR passes at Jyothi Auditorium.
              </p>
            </div>

            {/* Option 1: Primary Admin Google Sign-In (Official GSI Styled Button) */}
            <div className="p-5 bg-[#FAF8F3] border border-[#E6DFD1] rounded-xl space-y-3">
              <p className="text-xs uppercase tracking-wider font-semibold text-[#143628]">
                Primary Organizer ({OWNER_ADMIN_EMAIL})
              </p>
              <p className="text-xs text-[#57534E]">
                Sign in with your organizer Google account to unlock full admin controls and connect Google Sheets sync.
              </p>
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={authLoading}
                className="gsi-material-button inline-flex items-center gap-3 px-5 py-2.5 bg-white border border-[#747775] rounded-md text-sm font-medium text-[#1F1F1F] hover:bg-[#F8FAFD] shadow-sm disabled:opacity-50"
              >
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 48 48"
                  xmlns="http://www.w3.org/2000/svg"
                  aria-hidden="true"
                >
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                </svg>
                <span>{authLoading ? 'Signing in...' : 'Sign in with Google'}</span>
              </button>
            </div>

            {/* Option 2: Team Member Unlock with 1 of 3 Secret Codes */}
            <form
              onSubmit={handleUnlockWithSecretCode}
              className="p-5 bg-[#FAF8F3] border border-[#E6DFD1] rounded-xl space-y-4"
            >
              <div>
                <p className="text-xs uppercase tracking-wider font-semibold text-[#9B2326]">
                  Student Council Team Member Access
                </p>
                <p className="text-xs text-[#57534E] mt-1">
                  Have one of the 3 secret team codes? Enter your secret code and verify with Google to open the live dashboard and gate QR scanner.
                  {firebaseUser && (
                    <span className="block mt-1 font-medium text-[#143628]">
                      Currently signed in as {firebaseUser.email}
                    </span>
                  )}
                </p>
              </div>
              <div className="flex flex-col sm:flex-row gap-3">
                <div className="relative flex-1">
                  <Lock className="w-4 h-4 text-[#78716C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="password"
                    value={secretCodeInput}
                    onChange={(e) => setSecretCodeInput(e.target.value)}
                    placeholder="Enter team secret code"
                    className="w-full pl-10 pr-4 py-2.5 bg-white border border-[#D6CEBE] rounded-lg text-sm font-mono text-[#171513] focus:outline-none focus:border-[#9B2326]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={authLoading}
                  className="py-2.5 px-5 bg-[#143628] text-[#FAF8F3] text-sm font-medium rounded-lg hover:bg-[#0E271D] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {firebaseUser ? 'Verify Team Code' : 'Unlock with Code & Google'}
                </button>
              </div>
            </form>

            {authError && (
              <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800">
                {authError}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-widest text-[#6E675F]">
                  Cloud Admin Portal · {screening.siteName} · {firebaseUser?.email}
                </p>
                <h2 className="text-3xl font-display font-semibold text-[#171513] mt-1">
                  Real-Time Database, Google Sheets &amp; Gate Controls
                </h2>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSoundEnabled((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-[#D6CEBE] rounded-lg text-xs font-medium text-[#57534E] hover:text-[#171513]"
                >
                  {soundEnabled ? (
                    <Volume2 className="w-3.5 h-3.5 text-[#143628]" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5" />
                  )}
                  <span>{soundEnabled ? 'Alerts On' : 'Alerts Muted'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-[#D6CEBE] rounded-lg text-xs font-medium text-[#171513] hover:bg-[#FAF8F3]"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>

            {/* Live Payment Proof Notification Banner */}
            {(notifications.length > 0 || stats.pendingReviews > 0) && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Bell className="w-4 h-4 text-amber-800 shrink-0" />
                    <p className="text-sm font-semibold text-amber-950">
                      {stats.pendingReviews > 0
                        ? `${stats.pendingReviews} payment proof${
                            stats.pendingReviews > 1 ? 's' : ''
                          } awaiting your approval before QR passes are issued`
                        : 'New payment activity received'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {stats.pendingReviews > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setStatusFilter('pending_review');
                          setActiveTab('database');
                        }}
                        className="px-3 py-1.5 bg-[#9B2326] text-white text-xs font-medium rounded-lg hover:bg-[#821C1F] whitespace-nowrap shrink-0"
                      >
                        Review Pending ({stats.pendingReviews})
                      </button>
                    )}
                    {notifications.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setNotifications([])}
                        className="text-xs font-medium text-amber-900 underline underline-offset-4 px-2 py-1"
                      >
                        Dismiss alerts
                      </button>
                    )}
                  </div>
                </div>

                {bookings
                  .filter((b) => b.status === 'pending_review')
                  .slice(0, 3)
                  .map((pending) => (
                    <div
                      key={pending.id}
                      className="bg-white border border-amber-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-[#171513]">
                          {pending.guestName}
                          {pending.participants.length > 1
                            ? ` + ${pending.participants.length - 1} more`
                            : ''}{' '}
                          <span className="font-mono text-[#6E675F] font-normal">
                            ({pending.id})
                          </span>
                        </p>
                        <p className="text-[#57534E] mt-0.5 tabular-nums">
                          {pending.ticketCount} ticket{pending.ticketCount > 1 ? 's' : ''} ·{' '}
                          {pending.currencySymbol}
                          {pending.totalAmount}
                          {pending.upiReference ? ` · Ref: ${pending.upiReference}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleInspectBooking(pending)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#FAF8F3] border border-[#D6CEBE] rounded-md font-medium text-[#171513] hover:bg-[#EFEAE0]"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Check Payment Screenshot</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleBookingDecision(pending, 'approve')}
                          className="px-3 py-1.5 bg-[#14532D] text-white rounded-md font-medium hover:bg-[#0F3F22]"
                        >
                          Approve &amp; Issue QR
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleBookingDecision(pending, 'revoke')}
                          className="px-2.5 py-1.5 bg-rose-50 text-rose-700 border border-rose-200 rounded-md font-medium hover:bg-rose-100"
                        >
                          Revoke
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            )}

            {/* Live Admin KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-[#DFD7C8] rounded-xl p-5">
                <p className="text-xs uppercase tracking-wider text-[#6E675F]">Passes Booked</p>
                <p className="text-2xl font-display font-semibold text-[#171513] tabular-nums mt-1.5">
                  {stats.seatsReserved} / {stats.totalSeats}
                </p>
                <p className="text-xs text-[#6E675F] mt-1 tabular-nums">
                  {stats.totalBookings} reservations · Open seating
                </p>
              </div>
              <div className="bg-white border border-[#DFD7C8] rounded-xl p-5">
                <p className="text-xs uppercase tracking-wider text-[#6E675F]">Revenue Generated</p>
                <p className="text-2xl font-display font-semibold text-[#14532D] tabular-nums mt-1.5">
                  {screening.currencySymbol}
                  {stats.collectedRevenue}
                </p>
                <p className="text-xs text-[#6E675F] mt-1 tabular-nums">
                  {screening.currencySymbol}
                  {screening.ticketPrice} per ticket
                </p>
              </div>
              <div className="bg-white border border-[#DFD7C8] rounded-xl p-5">
                <p className="text-xs uppercase tracking-wider text-[#6E675F]">Checked In at Gate</p>
                <p className="text-2xl font-display font-semibold text-[#171513] tabular-nums mt-1.5">
                  {stats.admittedGuests} / {stats.seatsReserved}
                </p>
                <p className="text-xs text-[#6E675F] mt-1">Single-use QR admissions</p>
              </div>
              <div className="bg-white border border-[#DFD7C8] rounded-xl p-5">
                <p className="text-xs uppercase tracking-wider text-[#6E675F]">Awaiting Approval</p>
                <p className="text-2xl font-display font-semibold text-[#9B2326] tabular-nums mt-1.5">
                  {stats.pendingReviews}
                </p>
                <p className="text-xs text-[#6E675F] mt-1">Payments needing review</p>
              </div>
            </div>

            {/* Admin Navigation Tabs */}
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EAE4D7] rounded-lg w-fit">
              {(
                [
                  [
                    'database',
                    `Cloud Database & Sheets (${bookings.length})${
                      stats.pendingReviews > 0 ? ` · ${stats.pendingReviews} New` : ''
                    }`,
                  ],
                  ['scanner', 'Gate QR Scanner'],
                  ['payment-qr', 'Payment QR & Pricing'],
                  ['movie', 'Movie, Venue & Poster'],
                  ['labels', 'Site Copy & Labels'],
                  ...(isOwner ? ([['team-codes', `Team Codes (${teamCodes.length || 3})`]] as const) : []),
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    if (key !== 'scanner') stopCamera();
                    setSaveMessage(null);
                    setActiveTab(key);
                  }}
                  className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    activeTab === key
                      ? 'bg-white text-[#171513] shadow-sm'
                      : 'text-[#57534E] hover:text-[#171513]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Tab 1: Cloud Bookings Database + Live Google Sheets Sync + Excel Exports */}
            {activeTab === 'database' && (
              <div className="space-y-6">
                {/* Live Google Sheets Integration Panel */}
                <div className="bg-white border border-[#DFD7C8] rounded-xl p-5 md:p-6 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <p className="text-xs uppercase tracking-widest text-[#143628] font-semibold">
                        Live Google Sheets Backup &amp; Sync
                      </p>
                      <h3 className="text-lg font-display font-semibold text-[#171513] mt-0.5">
                        {adminSettings.spreadsheetId
                          ? adminSettings.spreadsheetTitle || 'Linked Google Sheet'
                          : 'Connect a Live Google Sheet'}
                      </h3>
                      <p className="text-xs text-[#57534E] mt-1">
                        Keep a lifetime spreadsheet backup of every participant, register number, payment status, and gate admission.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {!sheetsToken ? (
                        <button
                          type="button"
                          onClick={handleConnectGoogleSheets}
                          disabled={sheetsBusy}
                          className="gsi-material-button inline-flex items-center gap-2.5 px-4 py-2 bg-white border border-[#747775] rounded-md text-xs font-medium text-[#1F1F1F] hover:bg-[#F8FAFD]"
                        >
                          <svg
                            className="w-4 h-4"
                            viewBox="0 0 48 48"
                            xmlns="http://www.w3.org/2000/svg"
                            aria-hidden="true"
                          >
                            <path
                              fill="#EA4335"
                              d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                            />
                            <path
                              fill="#4285F4"
                              d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                            />
                            <path
                              fill="#FBBC05"
                              d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                            />
                            <path
                              fill="#34A853"
                              d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                            />
                          </svg>
                          <span>Connect Google Sheets</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={handleCreateGoogleSheet}
                            disabled={sheetsBusy}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#143628] text-white text-xs font-medium rounded-lg hover:bg-[#0E271D] disabled:opacity-50"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>Create Live Google Sheet</span>
                          </button>
                          {adminSettings.spreadsheetId && (
                            <button
                              type="button"
                              onClick={() => setConfirmSyncModalOpen(true)}
                              disabled={sheetsBusy}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#9B2326] text-white text-xs font-medium rounded-lg hover:bg-[#821C1F] disabled:opacity-50"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${sheetsBusy ? 'animate-spin' : ''}`} />
                              <span>Sync All Rows Now</span>
                            </button>
                          )}
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => setWebhookModalOpen(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] text-xs font-medium text-[#171513] rounded-lg hover:bg-[#EFEAE0]"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>
                          24/7 Background Webhook
                          {adminSettings.googleSheetWebhookUrl ? ' (Active)' : ''}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Link Existing Sheet or View Current Linked Sheet */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center pt-2 border-t border-[#EDE7DA]">
                    <form onSubmit={handleLinkExistingSheet} className="lg:col-span-7 flex gap-2">
                      <input
                        type="text"
                        value={sheetLinkInput}
                        onChange={(e) => setSheetLinkInput(e.target.value)}
                        placeholder="Paste existing Google Sheet URL or ID to link"
                        className="flex-1 px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-xs text-[#171513] focus:outline-none focus:border-[#9B2326]"
                      />
                      <button
                        type="submit"
                        disabled={sheetsBusy || !sheetLinkInput.trim()}
                        className="px-3.5 py-2 bg-[#171513] text-white text-xs font-medium rounded-lg hover:bg-[#2C2825] disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        Link Sheet
                      </button>
                    </form>

                    <div className="lg:col-span-5 flex flex-wrap items-center justify-between gap-3 text-xs">
                      {adminSettings.spreadsheetUrl ? (
                        <a
                          href={adminSettings.spreadsheetUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 font-medium text-[#143628] underline underline-offset-4 hover:text-[#0E271D]"
                        >
                          <span>Open Linked Sheet ({adminSettings.sheetTabName})</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      ) : (
                        <span className="text-[#6E675F]">No sheet linked yet</span>
                      )}

                      {adminSettings.spreadsheetId && (
                        <label className="inline-flex items-center gap-2 cursor-pointer text-[#171513] font-medium">
                          <input
                            type="checkbox"
                            checked={adminSettings.autoSyncSheets}
                            onChange={(e) => void handleToggleAutoSync(e.target.checked)}
                            className="rounded border-[#D6CEBE]"
                          />
                          <span>Auto-Sync Live</span>
                        </label>
                      )}
                    </div>
                  </div>

                  {sheetsStatusMsg && (
                    <p className="text-xs text-[#14532D] font-medium">{sheetsStatusMsg}</p>
                  )}
                  {sheetsError && <p className="text-xs text-rose-700">{sheetsError}</p>}
                </div>

                {/* Bookings Table & Offline File Exports */}
                <div className="bg-white border border-[#DFD7C8] rounded-xl overflow-hidden">
                  <div className="p-4 md:p-5 border-b border-[#EDE7DA] bg-[#FAF8F3] flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <h3 className="text-base font-semibold text-[#171513]">
                        Cloud Attendee &amp; Ticket Database
                      </h3>
                      <p className="text-xs text-[#6E675F] mt-0.5">
                        Real-time Firestore sync — persists across Wi-Fi drops, reloads, and server restarts.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => exportDatabaseToExcel(orgState)}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-[#143628] text-white text-xs font-medium rounded-lg hover:bg-[#0E271D] whitespace-nowrap shrink-0"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>Download Excel (.xlsx)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => exportBookingsToGoogleSheetsCsv(orgState)}
                        className="inline-flex items-center gap-2 px-3.5 py-2 bg-white border border-[#D6CEBE] text-xs font-medium text-[#171513] rounded-lg hover:bg-[#EFEAE0] whitespace-nowrap shrink-0"
                      >
                        <Table className="w-3.5 h-3.5" />
                        <span>Download CSV</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleCopyForGoogleSheets}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-[#D6CEBE] text-xs font-medium text-[#171513] rounded-lg hover:bg-[#EFEAE0] whitespace-nowrap shrink-0"
                      >
                        {copiedSheets ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[#14532D]" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy for Sheets</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="p-4 border-b border-[#EDE7DA] flex flex-wrap items-center justify-between gap-3">
                    <div className="relative w-full sm:w-80">
                      <Search className="w-4 h-4 text-[#78716C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search name, register no., email, phone, or code"
                        className="w-full pl-9 pr-3 py-1.5 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-xs text-[#171513] focus:outline-none focus:border-[#9B2326]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-1 p-1 bg-[#FAF8F3] rounded-lg">
                      {(['all', 'issued', 'pending_review', 'admitted', 'revoked'] as const).map(
                        (st) => (
                          <button
                            key={st}
                            type="button"
                            onClick={() => setStatusFilter(st)}
                            className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize ${
                              statusFilter === st
                                ? 'bg-white text-[#171513] shadow-sm'
                                : 'text-[#6E675F] hover:text-[#171513]'
                            }`}
                          >
                            {st.replace('_', ' ')}
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  {filteredBookings.length === 0 ? (
                    <div className="p-10 text-center text-sm text-[#6E675F]">
                      {bookings.length === 0
                        ? 'No bookings recorded yet. Registrations will appear here live in real time.'
                        : 'No reservations match your search or filter.'}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-[#EDE7DA] text-xs uppercase tracking-wider text-[#6E675F]">
                            <th className="py-3 px-4">Participants &amp; Register No.</th>
                            <th className="py-3 px-4">Passes &amp; Seating</th>
                            <th className="py-3 px-4">Revenue</th>
                            <th className="py-3 px-4">Gate Check-In</th>
                            <th className="py-3 px-4">Status</th>
                            <th className="py-3 px-4 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EDE7DA] text-sm">
                          {filteredBookings.map((b) => {
                            const admittedCount = b.tickets
                              ? b.tickets.filter((t) => t.status === 'admitted').length
                              : b.status === 'admitted'
                              ? b.ticketCount
                              : 0;
                            const isExpanded = expandedBookingId === b.id;
                            return (
                              <React.Fragment key={b.id}>
                                <tr className="hover:bg-[#FAF8F3]">
                                  <td className="py-3.5 px-4">
                                    {b.participants && b.participants.length > 0 ? (
                                      <div className="space-y-1">
                                        {b.participants.map((p) => (
                                          <div key={p.participantNumber}>
                                            <p className="font-semibold text-[#171513] leading-snug">
                                              {b.participants.length > 1
                                                ? `${p.participantNumber}. `
                                                : ''}
                                              {p.fullName}{' '}
                                              {p.registerNumber && (
                                                <span className="text-xs font-mono text-[#143628] font-medium">
                                                  ({p.registerNumber})
                                                </span>
                                              )}
                                            </p>
                                            <p className="text-[11px] text-[#6E675F]">
                                              {[p.email, p.phone].filter(Boolean).join(' · ')}
                                            </p>
                                          </div>
                                        ))}
                                      </div>
                                    ) : (
                                      <>
                                        <p className="font-semibold text-[#171513]">{b.guestName}</p>
                                        {b.registerNumber && (
                                          <p className="text-xs font-mono text-[#143628] font-medium">
                                            Reg: {b.registerNumber}
                                          </p>
                                        )}
                                        <p className="text-xs text-[#6E675F]">
                                          {[b.guestEmail, b.guestPhone].filter(Boolean).join(' · ')}
                                        </p>
                                      </>
                                    )}
                                    <p className="text-[11px] font-mono text-[#6E675F] mt-1">
                                      {b.id} · {new Date(b.createdAt).toLocaleDateString()}
                                    </p>
                                  </td>
                                  <td className="py-3.5 px-4 tabular-nums">
                                    <p className="font-medium text-[#171513]">
                                      {b.ticketCount} {b.ticketCount === 1 ? 'Ticket' : 'Tickets'}
                                    </p>
                                    <p className="text-xs text-[#6E675F]">
                                      {b.seatingPolicy || 'First-Come, First-Served'}
                                    </p>
                                  </td>
                                  <td className="py-3.5 px-4 font-mono tabular-nums font-semibold text-[#171513]">
                                    {b.currencySymbol}
                                    {b.totalAmount}
                                  </td>
                                  <td className="py-3.5 px-4 tabular-nums text-xs">
                                    <span className="font-semibold text-[#171513]">
                                      {admittedCount} / {b.ticketCount}
                                    </span>{' '}
                                    <span className="text-[#6E675F]">admitted</span>
                                  </td>
                                  <td className="py-3.5 px-4 text-xs font-medium">
                                    {b.status === 'issued' && (
                                      <span className="text-[#14532D]">Approved &amp; Issued</span>
                                    )}
                                    {b.status === 'admitted' && (
                                      <span className="text-sky-800">All Admitted</span>
                                    )}
                                    {b.status === 'pending_review' && (
                                      <span className="text-amber-800">Pending Approval</span>
                                    )}
                                    {b.status === 'revoked' && (
                                      <span className="text-rose-700">Revoked</span>
                                    )}
                                  </td>
                                  <td className="py-3.5 px-4 text-right space-x-2 whitespace-nowrap">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedBookingId(isExpanded ? null : b.id)
                                      }
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-[#FAF8F3] border border-[#D6CEBE] rounded-md hover:bg-[#EFEAE0]"
                                    >
                                      {isExpanded ? (
                                        <ChevronUp className="w-3.5 h-3.5" />
                                      ) : (
                                        <ChevronDown className="w-3.5 h-3.5" />
                                      )}
                                      <span>QRs ({b.ticketCount})</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleInspectBooking(b)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-[#FAF8F3] border border-[#D6CEBE] rounded-md hover:bg-[#EFEAE0]"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                      <span>Receipt</span>
                                    </button>
                                    {(b.status === 'pending_review' || b.status === 'revoked') && (
                                      <button
                                        type="button"
                                        onClick={() => void handleBookingDecision(b, 'approve')}
                                        className="px-2.5 py-1.5 text-xs font-medium bg-[#14532D] text-white rounded-md hover:bg-[#0F3F22]"
                                      >
                                        Approve
                                      </button>
                                    )}
                                    {b.status !== 'revoked' && (
                                      <button
                                        type="button"
                                        onClick={() => void handleBookingDecision(b, 'revoke')}
                                        className="px-2.5 py-1.5 text-xs font-medium bg-rose-50 text-rose-700 border border-rose-200 rounded-md hover:bg-rose-100"
                                      >
                                        Revoke
                                      </button>
                                    )}
                                  </td>
                                </tr>

                                {isExpanded && (
                                  <tr className="bg-[#FAF8F3]">
                                    <td colSpan={6} className="p-4">
                                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                                        {b.tickets.map((t) => (
                                          <div
                                            key={t.ticketId}
                                            className="bg-white border border-[#DFD7C8] rounded-lg p-3 flex items-center justify-between gap-2 text-xs"
                                          >
                                            <div className="min-w-0">
                                              <p className="font-semibold text-[#171513] truncate">
                                                {t.participantName}
                                              </p>
                                              {t.participantRegisterNumber && (
                                                <p className="font-mono text-[#143628]">
                                                  Reg: {t.participantRegisterNumber}
                                                </p>
                                              )}
                                              <p className="font-mono font-semibold text-[#9B2326] mt-0.5">
                                                {t.passCode}
                                              </p>
                                              <p className="text-[#6E675F] mt-0.5">
                                                Pass {t.ticketNumber}/{b.ticketCount} · Open Seating
                                              </p>
                                              <p className="mt-1">
                                                {t.status === 'admitted' ? (
                                                  <span className="text-sky-800 font-medium">
                                                    Admitted{' '}
                                                    {t.admittedAt
                                                      ? new Date(t.admittedAt).toLocaleTimeString()
                                                      : ''}
                                                  </span>
                                                ) : t.status === 'issued' ? (
                                                  <span className="text-[#14532D] font-medium">
                                                    Active · Ready
                                                  </span>
                                                ) : t.status === 'revoked' ? (
                                                  <span className="text-rose-700 font-medium">
                                                    Revoked
                                                  </span>
                                                ) : (
                                                  <span className="text-amber-800 font-medium">
                                                    Pending
                                                  </span>
                                                )}
                                              </p>
                                            </div>
                                            <div className="shrink-0 flex flex-col items-end gap-1.5">
                                              {t.status === 'issued' && (
                                                <div className="flex items-center gap-1.5">
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      void submitCheckIn(t.passCode);
                                                      setActiveTab('scanner');
                                                    }}
                                                    className="px-2.5 py-1.5 bg-[#143628] text-white rounded text-[11px] font-medium hover:bg-[#0E271D]"
                                                  >
                                                    Admit
                                                  </button>
                                                  <button
                                                    type="button"
                                                    onClick={() =>
                                                      void handleBookingDecision(
                                                        b,
                                                        'revoke',
                                                        t.ticketId
                                                      )
                                                    }
                                                    className="px-2 py-1.5 bg-rose-50 text-rose-700 border border-rose-200 rounded text-[11px] font-medium hover:bg-rose-100"
                                                  >
                                                    Revoke
                                                  </button>
                                                </div>
                                              )}
                                              {(t.status === 'revoked' ||
                                                t.status === 'pending_review') && (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    void handleBookingDecision(
                                                      b,
                                                      'approve',
                                                      t.ticketId
                                                    )
                                                  }
                                                  className="px-2.5 py-1.5 bg-[#14532D] text-white rounded text-[11px] font-medium hover:bg-[#0F3F22]"
                                                >
                                                  Accept Pass
                                                </button>
                                              )}
                                              {t.status === 'admitted' && (
                                                <div className="flex items-center gap-1.5">
                                                  <button
                                                    type="button"
                                                    onClick={() =>
                                                      void handleBookingDecision(
                                                        b,
                                                        'reset_admit',
                                                        t.ticketId
                                                      )
                                                    }
                                                    className="px-2 py-1 border border-[#D6CEBE] rounded text-[11px] text-[#57534E] hover:text-[#171513]"
                                                  >
                                                    Reset
                                                  </button>
                                                  <button
                                                    type="button"
                                                    onClick={() =>
                                                      void handleBookingDecision(
                                                        b,
                                                        'revoke',
                                                        t.ticketId
                                                      )
                                                    }
                                                    className="px-2 py-1 bg-rose-50 text-rose-700 border border-rose-200 rounded text-[11px] font-medium hover:bg-rose-100"
                                                  >
                                                    Revoke
                                                  </button>
                                                </div>
                                              )}
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Tab 2: Gate QR Scanner */}
            {activeTab === 'scanner' && (
              <div className="bg-white border border-[#DFD7C8] rounded-xl p-6 md:p-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
                <div className="lg:col-span-6 space-y-5">
                  <div>
                    <h3 className="text-xl font-display font-semibold text-[#171513]">
                      Auditorium Gate QR Scanner
                    </h3>
                    <p className="text-sm text-[#57534E] mt-1">
                      Each ticket QR code is strictly single-use. Once scanned at the gate, it is marked admitted and any second scan of the same QR code is automatically blocked.
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-3">
                    {!cameraActive ? (
                      <button
                        type="button"
                        onClick={startCameraScanner}
                        className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#143628] text-white text-xs font-medium rounded-lg hover:bg-[#0E271D]"
                      >
                        <Camera className="w-4 h-4" />
                        <span>Open Camera Scanner</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={stopCamera}
                        className="inline-flex items-center gap-2 px-4 py-2.5 bg-rose-700 text-white text-xs font-medium rounded-lg"
                      >
                        <X className="w-4 h-4" />
                        <span>Stop Camera</span>
                      </button>
                    )}

                    <label className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#FAF8F3] border border-[#D6CEBE] text-xs font-medium text-[#171513] rounded-lg cursor-pointer hover:bg-[#EFEAE0]">
                      <Upload className="w-4 h-4" />
                      <span>Scan QR Image File</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleScanUploadedQrImage(file);
                        }}
                        className="hidden"
                      />
                    </label>
                  </div>

                  {cameraError && <p className="text-xs text-rose-700">{cameraError}</p>}

                  {cameraActive && (
                    <div className="rounded-xl overflow-hidden border border-[#DFD7C8] bg-black aspect-video relative">
                      <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
                      <canvas ref={canvasRef} className="hidden" />
                    </div>
                  )}

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitCheckIn(scanInput);
                    }}
                    className="flex gap-2 pt-2"
                  >
                    <input
                      type="text"
                      value={scanInput}
                      onChange={(e) => setScanInput(e.target.value)}
                      placeholder="Pass code (e.g. XMAS-8F3A9C21) or QR payload"
                      className="flex-1 px-3.5 py-2.5 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm font-mono text-[#171513] focus:outline-none focus:border-[#9B2326]"
                    />
                    <button
                      type="submit"
                      disabled={checkingIn}
                      className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#9B2326] text-white text-sm font-medium rounded-lg hover:bg-[#821C1F] disabled:opacity-50"
                    >
                      <ScanLine className="w-4 h-4" />
                      <span>{checkingIn ? 'Checking...' : 'Verify & Admit'}</span>
                    </button>
                  </form>
                </div>

                <div
                  className={`lg:col-span-6 border rounded-xl p-6 flex flex-col justify-center ${
                    checkInResult
                      ? checkInResult.valid
                        ? 'bg-emerald-50/70 border-emerald-300'
                        : 'bg-rose-50/70 border-rose-300'
                      : 'bg-[#FAF8F3] border-[#E6DFD1]'
                  }`}
                >
                  {!checkInResult ? (
                    <div className="text-center py-8 space-y-2">
                      <ScanLine className="w-10 h-10 text-[#9E9588] mx-auto" />
                      <p className="text-sm font-medium text-[#171513]">Ready for Next Guest</p>
                      <p className="text-xs text-[#6E675F]">
                        Single-use verification status, participant name, register number, and open seating policy will appear here after scanning.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="flex items-center gap-2.5">
                        {checkInResult.valid ? (
                          <CheckCircle2 className="w-6 h-6 text-[#14532D]" />
                        ) : (
                          <ShieldAlert className="w-6 h-6 text-[#9B2326]" />
                        )}
                        <span
                          className={`text-lg font-display font-semibold ${
                            checkInResult.valid ? 'text-[#14532D]' : 'text-[#9B2326]'
                          }`}
                        >
                          {checkInResult.valid
                            ? 'Admission Approved (1 Guest)'
                            : checkInResult.outcome === 'already_admitted'
                            ? 'Duplicate Entry Blocked'
                            : 'Admission Denied'}
                        </span>
                      </div>
                      <p className="text-sm text-[#171513] leading-relaxed">
                        {checkInResult.message}
                      </p>

                      {checkInResult.booking && checkInResult.ticket && (
                        <div className="bg-white border border-[#DFD7C8] rounded-lg p-4 grid grid-cols-2 gap-3 text-xs">
                          <div>
                            <p className="text-[#6E675F]">Participant Name</p>
                            <p className="font-semibold text-[#171513] mt-0.5">
                              {checkInResult.ticket.participantName || checkInResult.booking.guestName}
                            </p>
                          </div>
                          <div>
                            <p className="text-[#6E675F]">Register Number</p>
                            <p className="font-mono font-semibold text-[#171513] mt-0.5">
                              {checkInResult.ticket.participantRegisterNumber ||
                                checkInResult.booking.registerNumber ||
                                '-'}
                            </p>
                          </div>
                          <div>
                            <p className="text-[#6E675F]">Pass &amp; Seating</p>
                            <p className="font-semibold text-[#171513] mt-0.5">
                              Pass #{checkInResult.ticket.ticketNumber}/{checkInResult.booking.ticketCount}{' '}
                              · First-Come, First-Served
                            </p>
                          </div>
                          <div>
                            <p className="text-[#6E675F]">Pass Code</p>
                            <p className="font-mono text-[#171513] mt-0.5">
                              {checkInResult.ticket.passCode}
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Tab 3: Payment QR & Pricing */}
            {activeTab === 'payment-qr' && (
              <form
                onSubmit={handleSaveConfig}
                className="bg-white border border-[#DFD7C8] rounded-xl p-6 md:p-8 grid grid-cols-1 lg:grid-cols-12 gap-8"
              >
                <div className="lg:col-span-5 flex flex-col items-center text-center bg-[#FAF8F3] border border-[#E6DFD1] rounded-xl p-6">
                  <p className="text-xs uppercase tracking-widest text-[#6E675F] font-semibold">
                    Your Payment QR Code
                  </p>
                  <div className="mt-4 w-56 h-56 bg-white border border-[#DFD7C8] rounded-xl flex items-center justify-center p-3 overflow-hidden">
                    {draft.paymentQrImage ? (
                      <img
                        src={draft.paymentQrImage}
                        alt="Uploaded Organizer Payment QR"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="text-center space-y-2 p-3">
                        <QrCode className="w-10 h-10 text-[#9E9588] mx-auto" />
                        <p className="text-xs text-[#6E675F]">
                          No custom QR image uploaded yet. Upload your GPay / PhonePe / Paytm / Bank QR image below.
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <label className="inline-flex items-center gap-2 px-4 py-2 bg-[#143628] text-white text-xs font-medium rounded-lg cursor-pointer hover:bg-[#0E271D]">
                      <Upload className="w-3.5 h-3.5" />
                      <span>{draft.paymentQrImage ? 'Replace QR Image' : 'Upload Payment QR'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleUploadPaymentQr(file);
                        }}
                        className="hidden"
                      />
                    </label>
                    {draft.paymentQrImage && (
                      <button
                        type="button"
                        onClick={() => {
                          setDraft({ ...draft, paymentQrImage: '' });
                          setDraftDirty(true);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-[#D6CEBE] text-xs font-medium text-rose-700 rounded-lg hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="lg:col-span-7 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        UPI ID (Displayed &amp; Copyable)
                      </label>
                      <input
                        type="text"
                        value={draft.upiId}
                        onChange={(e) => {
                          setDraft({ ...draft, upiId: e.target.value });
                          setDraftDirty(true);
                        }}
                        placeholder="yourname@okicici"
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm font-mono text-[#171513] focus:outline-none focus:border-[#9B2326]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Payee Display Name
                      </label>
                      <input
                        type="text"
                        value={draft.upiDisplayName}
                        onChange={(e) => {
                          setDraft({ ...draft, upiDisplayName: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Currency Symbol
                      </label>
                      <input
                        type="text"
                        value={draft.currencySymbol}
                        onChange={(e) => {
                          setDraft({ ...draft, currencySymbol: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Ticket Price (Per Person)
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={draft.ticketPrice}
                        onChange={(e) => {
                          setDraft({ ...draft, ticketPrice: Number(e.target.value) || 1 });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm font-mono tabular-nums text-[#171513] focus:outline-none focus:border-[#9B2326]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Total Auditorium Seats
                      </label>
                      <input
                        type="number"
                        min={10}
                        value={draft.totalSeats}
                        onChange={(e) => {
                          setDraft({ ...draft, totalSeats: Number(e.target.value) || 10 });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm font-mono tabular-nums text-[#171513] focus:outline-none focus:border-[#9B2326]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                      Payment QR Box Heading
                    </label>
                    <input
                      type="text"
                      value={draft.paymentQrHeading}
                      onChange={(e) => {
                        setDraft({ ...draft, paymentQrHeading: e.target.value });
                        setDraftDirty(true);
                      }}
                      className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                      Payment Instructions Shown to Guests
                    </label>
                    <textarea
                      rows={3}
                      value={draft.paymentInstructions}
                      onChange={(e) => {
                        setDraft({ ...draft, paymentInstructions: e.target.value });
                        setDraftDirty(true);
                      }}
                      className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
                    />
                  </div>

                  <div className="pt-2 flex flex-wrap items-center justify-between gap-4">
                    <span className="text-xs text-[#14532D] font-medium">{saveMessage || ''}</span>
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#9B2326] text-white text-sm font-medium rounded-lg hover:bg-[#821C1F] disabled:opacity-50"
                    >
                      <Save className="w-4 h-4" />
                      <span>{saving ? 'Saving...' : 'Save Payment QR & Pricing'}</span>
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* Tab 4: Movie, Venue, College Address & Poster */}
            {activeTab === 'movie' && (
              <form
                onSubmit={handleSaveConfig}
                className="bg-white border border-[#DFD7C8] rounded-xl p-6 md:p-8 grid grid-cols-1 lg:grid-cols-12 gap-8"
              >
                <div className="lg:col-span-4 space-y-5">
                  <div className="space-y-2.5">
                    <p className="text-xs uppercase tracking-widest text-[#6E675F] font-semibold">
                      Movie Poster (3:4)
                    </p>
                    <div className="aspect-[3/4] bg-[#171513] rounded-xl overflow-hidden border border-[#DFD7C8]">
                      <img
                        src={draft.posterUrl}
                        alt={draft.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#143628] text-white text-xs font-medium rounded-lg cursor-pointer hover:bg-[#0E271D]">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload Custom Poster</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleUploadPoster(file);
                        }}
                        className="hidden"
                      />
                    </label>
                  </div>

                  <div className="space-y-2.5 pt-4 border-t border-[#EDE7DA]">
                    <p className="text-xs uppercase tracking-widest text-[#6E675F] font-semibold">
                      Auditorium Banner (16:9)
                    </p>
                    <div className="aspect-video bg-[#171513] rounded-xl overflow-hidden border border-[#DFD7C8]">
                      <img
                        src={draft.venueBannerUrl}
                        alt={draft.auditorium}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[#FAF8F3] border border-[#D6CEBE] text-[#171513] text-xs font-medium rounded-lg cursor-pointer hover:bg-[#EFEAE0]">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload Auditorium Photo</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleUploadVenueBanner(file);
                        }}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>

                <div className="lg:col-span-8 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Movie Title
                      </label>
                      <input
                        type="text"
                        value={draft.title}
                        onChange={(e) => {
                          setDraft({ ...draft, title: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Hero Top Kicker Text
                      </label>
                      <input
                        type="text"
                        value={draft.heroKicker}
                        onChange={(e) => {
                          setDraft({ ...draft, heroKicker: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                      Tagline
                    </label>
                    <input
                      type="text"
                      value={draft.tagline}
                      onChange={(e) => {
                        setDraft({ ...draft, tagline: e.target.value });
                        setDraftDirty(true);
                      }}
                      className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Director Field Label
                      </label>
                      <input
                        type="text"
                        value={draft.directorLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, directorLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Director Name
                      </label>
                      <input
                        type="text"
                        value={draft.director}
                        onChange={(e) => {
                          setDraft({ ...draft, director: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Featuring Field Label
                      </label>
                      <input
                        type="text"
                        value={draft.castLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, castLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Featuring / Cast Names
                      </label>
                      <input
                        type="text"
                        value={draft.cast}
                        onChange={(e) => {
                          setDraft({ ...draft, cast: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                      Movie Description / Synopsis
                    </label>
                    <textarea
                      rows={4}
                      value={draft.description}
                      onChange={(e) => {
                        setDraft({ ...draft, description: e.target.value });
                        setDraftDirty(true);
                      }}
                      className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                      First-Come, First-Served Seating Notice
                    </label>
                    <textarea
                      rows={2}
                      value={draft.seatingNotice}
                      onChange={(e) => {
                        setDraft({ ...draft, seatingNotice: e.target.value });
                        setDraftDirty(true);
                      }}
                      className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Show Date
                      </label>
                      <input
                        type="text"
                        value={draft.showDate}
                        onChange={(e) => {
                          setDraft({ ...draft, showDate: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Show Time
                      </label>
                      <input
                        type="text"
                        value={draft.showTime}
                        onChange={(e) => {
                          setDraft({ ...draft, showTime: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Auditorium Hall
                      </label>
                      <input
                        type="text"
                        value={draft.auditorium}
                        onChange={(e) => {
                          setDraft({ ...draft, auditorium: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Venue Address
                      </label>
                      <input
                        type="text"
                        value={draft.venueAddress}
                        onChange={(e) => {
                          setDraft({ ...draft, venueAddress: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        College / Campus Address Section
                      </label>
                      <input
                        type="text"
                        value={draft.collegeAddress}
                        onChange={(e) => {
                          setDraft({ ...draft, collegeAddress: e.target.value });
                          setDraftDirty(true);
                        }}
                        placeholder="College Name, Campus Block / City"
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Runtime
                      </label>
                      <input
                        type="text"
                        value={draft.duration}
                        onChange={(e) => {
                          setDraft({ ...draft, duration: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Language
                      </label>
                      <input
                        type="text"
                        value={draft.language}
                        onChange={(e) => {
                          setDraft({ ...draft, language: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1.5">
                        Certificate
                      </label>
                      <input
                        type="text"
                        value={draft.rating}
                        onChange={(e) => {
                          setDraft({ ...draft, rating: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513]"
                      />
                    </div>
                  </div>

                  <div className="pt-2 flex flex-wrap items-center justify-between gap-4">
                    <span className="text-xs text-[#14532D] font-medium">{saveMessage || ''}</span>
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#9B2326] text-white text-sm font-medium rounded-lg hover:bg-[#821C1F] disabled:opacity-50"
                    >
                      <Save className="w-4 h-4" />
                      <span>{saving ? 'Saving...' : 'Save & Publish Movie Details'}</span>
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* Tab 5: Full Site Copy & Minute Labels Editor */}
            {activeTab === 'labels' && (
              <form
                onSubmit={handleSaveConfig}
                className="bg-white border border-[#DFD7C8] rounded-xl p-6 md:p-8 space-y-8"
              >
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#EDE7DA] pb-4">
                  <div>
                    <h3 className="text-xl font-display font-semibold text-[#171513]">
                      Customize Every Website Label &amp; Text
                    </h3>
                    <p className="text-xs text-[#6E675F] mt-1">
                      Edit the website name, top navigation links, CTA buttons, booking form labels, and section headings.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleResetDefaults()}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] text-xs font-medium text-[#171513] rounded-lg hover:bg-[#EFEAE0]"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset to Defaults</span>
                  </button>
                </div>

                {/* Group 1: Website Brand & Navigation Bar */}
                <div className="space-y-3">
                  <h4 className="text-xs uppercase tracking-widest text-[#6E675F] font-semibold">
                    Website Name &amp; Top Navigation Bar
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Website Name (Logo Text)
                      </label>
                      <input
                        type="text"
                        value={draft.siteName}
                        onChange={(e) => {
                          setDraft({ ...draft, siteName: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Nav Link 1 (Screening)
                      </label>
                      <input
                        type="text"
                        value={draft.navScreeningLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, navScreeningLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Nav Link 2 (Book Tickets)
                      </label>
                      <input
                        type="text"
                        value={draft.navBookLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, navBookLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Nav Link 3 (My Tickets)
                      </label>
                      <input
                        type="text"
                        value={draft.navMyTicketsLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, navMyTicketsLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Nav Link 4 (Admin Portal)
                      </label>
                      <input
                        type="text"
                        value={draft.navAdminLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, navAdminLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Top-Right CTA Button
                      </label>
                      <input
                        type="text"
                        value={draft.navCtaLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, navCtaLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                  </div>
                </div>

                {/* Group 2: Hero Buttons & Strip Headings */}
                <div className="space-y-3 pt-4 border-t border-[#EDE7DA]">
                  <h4 className="text-xs uppercase tracking-widest text-[#6E675F] font-semibold">
                    Hero Actions &amp; Summary Strip Headings
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Hero Primary Button
                      </label>
                      <input
                        type="text"
                        value={draft.heroPrimaryCta}
                        onChange={(e) => {
                          setDraft({ ...draft, heroPrimaryCta: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Hero Secondary Link
                      </label>
                      <input
                        type="text"
                        value={draft.heroSecondaryLink}
                        onChange={(e) => {
                          setDraft({ ...draft, heroSecondaryLink: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Column 1 Label
                      </label>
                      <input
                        type="text"
                        value={draft.stripDateLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, stripDateLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Column 2 Label
                      </label>
                      <input
                        type="text"
                        value={draft.stripAuditoriumLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, stripAuditoriumLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Column 3 Label
                      </label>
                      <input
                        type="text"
                        value={draft.stripPriceLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, stripPriceLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Column 4 Label
                      </label>
                      <input
                        type="text"
                        value={draft.stripAvailabilityLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, stripAvailabilityLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                  </div>
                </div>

                {/* Group 3: Booking Form & Guest Fields */}
                <div className="space-y-3 pt-4 border-t border-[#EDE7DA]">
                  <h4 className="text-xs uppercase tracking-widest text-[#6E675F] font-semibold">
                    Booking Section &amp; Attendee Form Fields
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Booking Kicker
                      </label>
                      <input
                        type="text"
                        value={draft.bookingKicker}
                        onChange={(e) => {
                          setDraft({ ...draft, bookingKicker: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Booking Heading
                      </label>
                      <input
                        type="text"
                        value={draft.bookingHeading}
                        onChange={(e) => {
                          setDraft({ ...draft, bookingHeading: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Guest Name Field Label
                      </label>
                      <input
                        type="text"
                        value={draft.guestNameLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, guestNameLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Register Number Field Label
                      </label>
                      <input
                        type="text"
                        value={draft.registerNumberLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, registerNumberLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Email Field Label
                      </label>
                      <input
                        type="text"
                        value={draft.guestEmailLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, guestEmailLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Phone Field Label
                      </label>
                      <input
                        type="text"
                        value={draft.guestPhoneLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, guestPhoneLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-[#171513] pt-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.requireRegisterNumber}
                      onChange={(e) => {
                        setDraft({ ...draft, requireRegisterNumber: e.target.checked });
                        setDraftDirty(true);
                      }}
                      className="rounded border-[#D6CEBE]"
                    />
                    <span>Make Register Number mandatory when booking tickets</span>
                  </label>
                </div>

                {/* Group 4: How It Works, Find Pass & Footer */}
                <div className="space-y-3 pt-4 border-t border-[#EDE7DA]">
                  <h4 className="text-xs uppercase tracking-widest text-[#6E675F] font-semibold">
                    Instructions, Pass Lookup &amp; Footer
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        How It Works Heading
                      </label>
                      <input
                        type="text"
                        value={draft.howItWorksHeading}
                        onChange={(e) => {
                          setDraft({ ...draft, howItWorksHeading: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Footer Tagline
                      </label>
                      <input
                        type="text"
                        value={draft.footerNote}
                        onChange={(e) => {
                          setDraft({ ...draft, footerNote: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Step 01 Copy
                      </label>
                      <textarea
                        rows={2}
                        value={draft.howItWorksStep1}
                        onChange={(e) => {
                          setDraft({ ...draft, howItWorksStep1: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Step 02 Copy
                      </label>
                      <textarea
                        rows={2}
                        value={draft.howItWorksStep2}
                        onChange={(e) => {
                          setDraft({ ...draft, howItWorksStep2: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Step 03 Copy
                      </label>
                      <textarea
                        rows={2}
                        value={draft.howItWorksStep3}
                        onChange={(e) => {
                          setDraft({ ...draft, howItWorksStep3: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-xs"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Find Pass Kicker
                      </label>
                      <input
                        type="text"
                        value={draft.findPassKicker}
                        onChange={(e) => {
                          setDraft({ ...draft, findPassKicker: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Find Pass Heading
                      </label>
                      <input
                        type="text"
                        value={draft.findPassHeading}
                        onChange={(e) => {
                          setDraft({ ...draft, findPassHeading: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#171513] mb-1">
                        Find Pass Button
                      </label>
                      <input
                        type="text"
                        value={draft.findPassButtonLabel}
                        onChange={(e) => {
                          setDraft({ ...draft, findPassButtonLabel: e.target.value });
                          setDraftDirty(true);
                        }}
                        className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#171513] mb-1">
                      Find Pass Description
                    </label>
                    <input
                      type="text"
                      value={draft.findPassDescription}
                      onChange={(e) => {
                        setDraft({ ...draft, findPassDescription: e.target.value });
                        setDraftDirty(true);
                      }}
                      className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm"
                    />
                  </div>
                </div>

                <div className="pt-2 flex flex-wrap items-center justify-between gap-4 border-t border-[#EDE7DA]">
                  <span className="text-xs text-[#14532D] font-medium">{saveMessage || ''}</span>
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-2 px-6 py-2.5 bg-[#9B2326] text-white text-sm font-medium rounded-lg hover:bg-[#821C1F] disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>{saving ? 'Saving...' : 'Save & Publish All Labels'}</span>
                  </button>
                </div>
              </form>
            )}

            {/* Tab 6: Team Secret Codes (Owner Only) */}
            {activeTab === 'team-codes' && isOwner && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 bg-white border border-[#DFD7C8] rounded-xl p-6 space-y-5">
                  <div>
                    <h3 className="text-xl font-display font-semibold text-[#171513]">
                      Team Secret Access Codes
                    </h3>
                    <p className="text-xs text-[#57534E] mt-1">
                      Share any of these 3 secret codes with your Student Council team members so they can log into the Admin Portal &amp; Gate QR Scanner on their own phones.
                    </p>
                  </div>

                  <div className="space-y-3">
                    {teamCodes.map((tc) => (
                      <div
                        key={tc.code}
                        className="p-4 bg-[#FAF8F3] border border-[#DFD7C8] rounded-xl flex flex-wrap items-center justify-between gap-3"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <KeyRound className="w-4 h-4 text-[#9B2326]" />
                            <span className="font-mono font-semibold text-sm text-[#171513]">
                              {tc.code}
                            </span>
                            <span
                              className={`text-[11px] font-medium ${
                                tc.active ? 'text-[#14532D]' : 'text-rose-700'
                              }`}
                            >
                              · {tc.active ? 'Active' : 'Paused'}
                            </span>
                          </div>
                          <p className="text-xs text-[#57534E] mt-1">{tc.label}</p>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(tc.code);
                              setCopiedCode(tc.code);
                              setTimeout(() => setCopiedCode(null), 2000);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-[#D6CEBE] rounded-md text-xs font-medium text-[#171513] hover:bg-[#EFEAE0]"
                          >
                            {copiedCode === tc.code ? (
                              <Check className="w-3.5 h-3.5 text-[#14532D]" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{copiedCode === tc.code ? 'Copied' : 'Copy'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void upsertTeamCode({
                                code: tc.code,
                                label: tc.label,
                                active: !tc.active,
                              }).then(refreshOwnerMetadata)
                            }
                            className="px-2.5 py-1.5 bg-white border border-[#D6CEBE] rounded-md text-xs font-medium text-[#171513] hover:bg-[#EFEAE0]"
                          >
                            {tc.active ? 'Pause' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void deleteTeamCode(tc.code).then(refreshOwnerMetadata)
                            }
                            className="p-1.5 text-rose-700 hover:bg-rose-50 rounded-md"
                            title="Delete secret code"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <form
                    onSubmit={handleAddTeamCode}
                    className="pt-4 border-t border-[#EDE7DA] grid grid-cols-1 sm:grid-cols-12 gap-2"
                  >
                    <input
                      type="text"
                      value={newTeamCode}
                      onChange={(e) => setNewTeamCode(e.target.value.toUpperCase())}
                      placeholder="NEW-CODE-2026"
                      className="sm:col-span-5 px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-xs font-mono text-[#171513]"
                    />
                    <input
                      type="text"
                      value={newTeamLabel}
                      onChange={(e) => setNewTeamLabel(e.target.value)}
                      placeholder="Team role label (e.g. Gate 2 Scanner)"
                      className="sm:col-span-5 px-3 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-xs text-[#171513]"
                    />
                    <button
                      type="submit"
                      className="sm:col-span-2 px-3 py-2 bg-[#143628] text-white text-xs font-medium rounded-lg hover:bg-[#0E271D]"
                    >
                      Add
                    </button>
                  </form>
                </div>

                <div className="lg:col-span-5 bg-white border border-[#DFD7C8] rounded-xl p-6 space-y-4">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#143628]" />
                    <h3 className="text-lg font-display font-semibold text-[#171513]">
                      Authorized Team Members
                    </h3>
                  </div>
                  <p className="text-xs text-[#57534E]">
                    Team members who unlocked access with a secret code. You can revoke any member anytime.
                  </p>
                  {adminMembers.length === 0 ? (
                    <p className="text-xs text-[#6E675F] py-4">
                      No team members have unlocked access yet.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {adminMembers.map((m) => (
                        <div
                          key={m.uid}
                          className="p-3 bg-[#FAF8F3] border border-[#DFD7C8] rounded-lg flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-[#171513] truncate">{m.email}</p>
                            <p className="text-[#6E675F] font-mono">Code: {m.codeUsed}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void revokeAdminMember(m.uid).then(refreshOwnerMetadata)
                            }
                            className="px-2.5 py-1 bg-rose-50 text-rose-700 border border-rose-200 rounded text-[11px] font-medium hover:bg-rose-100 shrink-0"
                          >
                            Revoke
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Explicit Confirmation Modal Before Updating Google Sheet (workspace-integration rule) */}
      {confirmSyncModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white border border-[#DFD7C8] rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-display font-semibold text-[#171513]">
              Confirm Google Sheet Sync
            </h3>
            <p className="text-sm text-[#57534E] leading-relaxed">
              This will update tab{' '}
              <span className="font-semibold text-[#171513]">{adminSettings.sheetTabName}</span> in
              spreadsheet{' '}
              <span className="font-semibold text-[#171513]">
                &ldquo;{adminSettings.spreadsheetTitle || adminSettings.spreadsheetId}&rdquo;
              </span>{' '}
              with <span className="font-mono font-semibold">{totalTicketRowCount}</span> participant
              ticket rows from {bookings.length} reservations.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmSyncModalOpen(false)}
                className="px-4 py-2 bg-[#FAF8F3] border border-[#D6CEBE] text-xs font-medium text-[#171513] rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmedSheetSync()}
                className="px-4 py-2 bg-[#143628] text-white text-xs font-medium rounded-lg hover:bg-[#0E271D]"
              >
                Confirm &amp; Update Sheet
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 24/7 Google Apps Script Webhook Modal */}
      {webhookModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white border border-[#DFD7C8] rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-start justify-between gap-4 border-b border-[#EDE7DA] pb-3">
              <div>
                <h3 className="text-xl font-display font-semibold text-[#171513]">
                  24/7 Live Auto-Append to Google Sheets
                </h3>
                <p className="text-xs text-[#57534E] mt-1">
                  So registrations append to your Google Sheet even when no admin browser tab is open, deploy this Apps Script once inside your Google Sheet.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWebhookModalOpen(false)}
                className="p-1.5 text-[#6E675F] hover:text-[#171513]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <ol className="text-xs text-[#35312D] space-y-1.5 list-decimal pl-4">
              <li>Open your Google Sheet and click Extensions &rarr; Apps Script.</li>
              <li>Paste the script below, click Deploy &rarr; New Deployment &rarr; Web App.</li>
              <li>Set &ldquo;Who has access&rdquo; to Anyone, click Deploy, and paste the Web App URL below.</li>
            </ol>

            <div className="relative">
              <pre className="bg-[#171513] text-[#FAF8F3] text-[11px] font-mono p-4 rounded-lg overflow-x-auto">
                {GOOGLE_APPS_SCRIPT_SNIPPET}
              </pre>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(GOOGLE_APPS_SCRIPT_SNIPPET);
                  setCopiedScript(true);
                  setTimeout(() => setCopiedScript(false), 2000);
                }}
                className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 px-2.5 py-1 bg-white/15 hover:bg-white/25 text-white text-[11px] rounded"
              >
                {copiedScript ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{copiedScript ? 'Copied' : 'Copy Code'}</span>
              </button>
            </div>

            <form onSubmit={handleSaveWebhook} className="space-y-3 pt-2">
              <label className="block text-xs font-semibold text-[#171513]">
                Apps Script Web App URL
              </label>
              <input
                type="url"
                value={webhookDraft}
                onChange={(e) => setWebhookDraft(e.target.value)}
                placeholder="https://script.google.com/macros/s/.../exec"
                className="w-full px-3.5 py-2 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-xs font-mono text-[#171513]"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setWebhookModalOpen(false)}
                  className="px-4 py-2 bg-[#FAF8F3] border border-[#D6CEBE] text-xs font-medium rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sheetsBusy}
                  className="px-4 py-2 bg-[#143628] text-white text-xs font-medium rounded-lg hover:bg-[#0E271D]"
                >
                  Save Webhook URL
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Receipt Inspection Modal */}
      {inspectingBooking && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white border border-[#DFD7C8] rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between gap-4 border-b border-[#EDE7DA] pb-4">
              <div>
                <p className="text-xs font-mono text-[#6E675F]">
                  {inspectingBooking.id} · {inspectingBooking.passCode}
                  {inspectingBooking.registerNumber
                    ? ` · Reg: ${inspectingBooking.registerNumber}`
                    : ''}
                </p>
                <h3 className="text-xl font-display font-semibold text-[#171513] mt-0.5">
                  {inspectingBooking.guestName} ({inspectingBooking.ticketCount} Tickets)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectingBooking(null)}
                className="p-1.5 text-[#6E675F] hover:text-[#171513]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div>
                <p className="text-xs uppercase tracking-wider text-[#6E675F] font-semibold mb-2">
                  Uploaded Payment Proof
                </p>
                {proofLoading ? (
                  <div className="w-full h-56 rounded-lg border border-[#DFD7C8] bg-[#FAF8F3] flex items-center justify-center text-xs text-[#6E675F]">
                    Loading payment screenshot...
                  </div>
                ) : inspectingBooking.paymentScreenshot ? (
                  <img
                    src={inspectingBooking.paymentScreenshot}
                    alt="Guest payment proof"
                    referrerPolicy="no-referrer"
                    className="w-full max-h-80 object-contain rounded-lg border border-[#DFD7C8] bg-[#FAF8F3]"
                  />
                ) : (
                  <div className="w-full h-56 rounded-lg border border-[#DFD7C8] bg-[#FAF8F3] flex items-center justify-center text-xs text-[#6E675F]">
                    No screenshot image available.
                  </div>
                )}
              </div>
              <div className="space-y-3 text-sm">
                <div>
                  <p className="text-xs text-[#6E675F]">Expected Payment</p>
                  <p className="font-mono font-semibold text-[#171513]">
                    {inspectingBooking.currencySymbol}
                    {inspectingBooking.totalAmount}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#6E675F]">
                    Registered Participants ({inspectingBooking.ticketCount})
                  </p>
                  <div className="mt-1 space-y-1">
                    {inspectingBooking.participants.map((p) => (
                      <p key={p.participantNumber} className="text-xs text-[#171513]">
                        <span className="font-semibold">{p.fullName}</span>
                        {p.registerNumber ? ` · ${p.registerNumber}` : ''}
                        {p.phone ? ` · ${p.phone}` : ''}
                      </p>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs text-[#6E675F]">UTR / Reference</p>
                  <p className="font-mono text-[#171513]">
                    {inspectingBooking.upiReference || inspectingBooking.aiVerification.extractedUtr}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#6E675F]">Approval Status</p>
                  <p className="text-[#57534E]">
                    {inspectingBooking.status === 'revoked'
                      ? 'Revoked by admin — QR passes are disabled.'
                      : inspectingBooking.status === 'pending_review'
                      ? 'Awaiting admin payment approval before QR passes are issued.'
                      : 'Approved — single-use entry QR passes issued.'}
                  </p>
                </div>
                <div className="pt-3 flex flex-wrap gap-2">
                  {(inspectingBooking.status !== 'issued' &&
                    inspectingBooking.status !== 'admitted') ||
                  inspectingBooking.tickets.some(
                    (t) => t.status === 'revoked' || t.status === 'pending_review'
                  ) ? (
                    <button
                      type="button"
                      onClick={() => void handleBookingDecision(inspectingBooking, 'approve')}
                      className="px-4 py-2 bg-[#14532D] text-white text-xs font-medium rounded-lg hover:bg-[#0F3F22]"
                    >
                      Approve &amp; Issue {inspectingBooking.ticketCount} QR Pass(es)
                    </button>
                  ) : null}
                  {inspectingBooking.status !== 'revoked' && (
                    <button
                      type="button"
                      onClick={() => void handleBookingDecision(inspectingBooking, 'revoke')}
                      className="px-4 py-2 bg-rose-50 text-rose-700 border border-rose-200 text-xs font-medium rounded-lg hover:bg-rose-100"
                    >
                      Revoke All Passes
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
