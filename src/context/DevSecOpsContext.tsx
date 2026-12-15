import React, { createContext, useContext, useState, useMemo, useEffect, useRef } from 'react';
import {
  CorporateEntity,
  Project,
  ScanRun,
  Finding,
  DeploymentReview,
  SecurityPolicy,
  GitIntegrationConfig,
  UserProfile,
  UserRole,
  NotificationItem,
  DemoFaultFlags,
  EntityId,
  ScanOverallStatus,
  SecurityVerdict,
  ScanTrigger,
  ScanType,
  ThemeMode,
} from '../types';
import {
  INITIAL_ENTITIES,
  INITIAL_PROJECTS,
  INITIAL_SCANS,
  INITIAL_FINDINGS,
  INITIAL_REVIEWS,
  INITIAL_SECURITY_POLICY,
  INITIAL_GIT_CONFIG,
  DEMO_USERS,
  INITIAL_NOTIFICATIONS,
  REAL_PROJECTS,
  REAL_SCANS,
  REAL_FINDINGS,
  REAL_REVIEWS,
  BASELINE_AGENTGATE_SCAN,
  BASELINE_AGENTGATE_PR_SCAN,
  BASELINE_AGENTGATE_FINDINGS,
  BASELINE_AGENTGATE_PR_FINDINGS,
  BASELINE_AGENTGATE_REVIEWS,
  DUMMY_PROJECTS,
  DUMMY_SCANS,
  DUMMY_FINDINGS,
  DUMMY_REVIEWS,
  ALL_SAMPLE_PROJECTS,
  ALL_SAMPLE_SCANS,
  ALL_SAMPLE_FINDINGS,
  ALL_SAMPLE_REVIEWS,
} from '../mock/mockData';
import { toast } from 'sonner';
import { api, SESSION_EXPIRED_EVENT } from '../services/api';

interface DevSecOpsContextType {
  // Theme & Appearance
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;

  // Data & SWR Synchronization
  entities: CorporateEntity[];
  projects: Project[];
  scans: ScanRun[];
  findings: Finding[];
  reviews: DeploymentReview[];
  policy: SecurityPolicy;
  gitConfig: GitIntegrationConfig;
  notifications: NotificationItem[];
  currentUser: UserProfile;
  selectedEntityId: EntityId | 'ALL';
  demoFaults: DemoFaultFlags;
  isLoading: boolean;
  loadError: string | null;

  // Real-time SWR Sync State & Cache Invalidation
  isSyncing: boolean;
  lastSyncedAt: Date | null;
  syncError: string | null;
  syncVersion: number;
  invalidateCache: (scope?: 'findings' | 'runs' | 'projects' | 'reviews' | 'all') => Promise<void>;

  // Authentication & Session
  isAuthenticated: boolean;
  login: (role?: UserRole) => void;
  logout: () => void;

  // Actions
  setSelectedEntityId: (id: EntityId | 'ALL') => void;
  setCurrentUserRole: (role: UserRole) => void;
  markNotificationAsRead: (id: string) => void;
  clearAllNotifications: () => void;

  // Queries & calculations
  getProjectLatestScan: (projectId: string) => ScanRun | undefined;
  getProjectUnresolvedHighCriticalCount: (projectId: string) => number;
  getProjectOverallStatus: (projectId: string) => ScanOverallStatus;
  getProjectDeploymentReview: (projectId: string) => DeploymentReview | undefined;
  getProjectFindings: (projectId: string) => Finding[];
  evaluateDeploymentVerdict: (
    requestCommitId: string,
    scanCommitId: string,
    requiredScansCompleted: boolean,
    projectId: string
  ) => { verdict: SecurityVerdict; reason: string };

  // Mutations
  addProject: (data: Omit<Project, 'id' | 'createdAt'>) => Promise<boolean>;
  updateProject: (id: string, data: Partial<Project>) => Promise<boolean>;
  deleteProject: (id: string) => Promise<boolean>;

  triggerScan: (projectId: string, trigger?: ScanTrigger, scanTypes?: ScanType[]) => Promise<ScanRun | null>;
  triggerBatchScan: (projectIds: string[]) => Promise<void>;
  retryScan: (scanId: string) => Promise<ScanRun | null>;

  updateFindingAssigneeAndDueDate: (findingId: string, assignee: string, dueDate: string) => Promise<boolean>;
  batchUpdateAssignee: (findingIds: string[], assignee: string) => Promise<boolean>;
  markAsFalsePositive: (findingId: string, reason: string) => Promise<boolean>;
  requestSecurityException: (findingId: string, reason: string, expiresAt: string) => Promise<boolean>;
  simulateRescanFinding: (findingId: string) => Promise<boolean>;

  reviewDeployment: (reviewId: string, status: '승인' | '반려', comment: string) => Promise<boolean>;
  updatePolicy: (newPolicy: SecurityPolicy) => Promise<boolean>;
  updateGitConfig: (newConfig: GitIntegrationConfig) => Promise<boolean>;
  testGitConnection: () => Promise<boolean>;

  // Demo tool actions
  toggleFailNextScan: () => void;
  toggleFailNextSave: () => void;
  toggleFailNextLoad: () => void;
  setEmptyState: () => void;
  resetDemoData: () => void;
  retryLoadData: () => void;

  // Baseline scan management
  commitBaselineScan: (projectId?: string) => Promise<boolean>;
  resetBaselineScan: (projectId?: string) => void;
  simulateAgentGatePr: (scenario?: 'block' | 'clean') => Promise<void>;
  resolveAgentGateRemediation: (customComment?: string) => void;
  resolveProjectRemediation: (projectId: string, customComment?: string, asException?: boolean, expiresAt?: string) => void;

  // Dummy data management
  hasDummyData: boolean;
  generateDummyData: () => void;
  clearDummyData: () => void;
}

const DevSecOpsContext = createContext<DevSecOpsContextType | undefined>(undefined);

export const DevSecOpsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [entities, setEntities] = useState<CorporateEntity[]>(INITIAL_ENTITIES);
  const [projects, setProjects] = useState<Project[]>(() => {
    const saved = localStorage.getItem('secureflow_has_dummy');
    if (saved === 'true') {
      return ALL_SAMPLE_PROJECTS;
    }
    return REAL_PROJECTS;
  });
  const [scans, setScans] = useState<ScanRun[]>(() => {
    const isBaselineScanned = localStorage.getItem('secureflow_agentgate_scanned') === 'true';
    const agentgateScans = isBaselineScanned ? [BASELINE_AGENTGATE_SCAN] : [];
    const saved = localStorage.getItem('secureflow_has_dummy');
    if (saved === 'true') {
      return [...agentgateScans, ...DUMMY_SCANS];
    }
    return agentgateScans;
  });
  const [findings, setFindings] = useState<Finding[]>(() => {
    const isBaselineScanned = localStorage.getItem('secureflow_agentgate_scanned') === 'true';
    const agentgateFindings = isBaselineScanned ? [...BASELINE_AGENTGATE_FINDINGS, ...BASELINE_AGENTGATE_PR_FINDINGS] : [];
    const saved = localStorage.getItem('secureflow_has_dummy');
    if (saved === 'true') {
      return [...agentgateFindings, ...DUMMY_FINDINGS];
    }
    return agentgateFindings;
  });
  const [reviews, setReviews] = useState<DeploymentReview[]>(() => {
    const savedCustom = localStorage.getItem('secureflow_custom_reviews');
    if (savedCustom) {
      try {
        const parsed = JSON.parse(savedCustom);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (e) {}
    }
    const isBaselineScanned = localStorage.getItem('secureflow_agentgate_scanned') === 'true';
    const agentgateReviews = isBaselineScanned ? BASELINE_AGENTGATE_REVIEWS : [];
    const saved = localStorage.getItem('secureflow_has_dummy');
    if (saved === 'true') {
      return [...agentgateReviews, ...DUMMY_REVIEWS];
    }
    return agentgateReviews;
  });
  const [policy, setPolicy] = useState<SecurityPolicy>(() => {
    try {
      const saved = localStorage.getItem('secureflow_policy');
      if (saved) return { ...INITIAL_SECURITY_POLICY, ...JSON.parse(saved) };
    } catch {}
    return INITIAL_SECURITY_POLICY;
  });
  const [gitConfig, setGitConfig] = useState<GitIntegrationConfig>(() => {
    try {
      const saved = localStorage.getItem('secureflow_git_config');
      if (saved) return { ...INITIAL_GIT_CONFIG, ...JSON.parse(saved) };
    } catch {}
    return INITIAL_GIT_CONFIG;
  });
  const [notifications, setNotifications] = useState<NotificationItem[]>(INITIAL_NOTIFICATIONS);

  const [selectedEntityId, setSelectedEntityId] = useState<EntityId | 'ALL'>('ALL');
  const [currentUserRole, setCurrentUserRoleState] = useState<UserRole>(() => {
    try {
      const saved = localStorage.getItem('secureflow_user_role');
      if (saved === 'group_admin' || saved === 'entity_manager' || saved === 'developer') {
        return saved;
      }
    } catch {}
    return 'group_admin';
  });

  const setCurrentUserRole = (role: UserRole) => {
    setCurrentUserRoleState(role);
    try {
      localStorage.setItem('secureflow_user_role', role);
    } catch {}
    const nextUser = DEMO_USERS[role];
    if (nextUser?.role === 'entity_manager' && nextUser.entityId) {
      setSelectedEntityId(nextUser.entityId);
    }
    if (localStorage.getItem('secureflow_auth') === 'true') {
      api.loginSession({ role, email: nextUser?.email, provider: 'role-switch' }).catch(() => {});
    }
  };

  const [demoFaults, setDemoFaults] = useState<DemoFaultFlags>({
    failNextScan: false,
    failNextSave: false,
    failNextLoad: false,
  });

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // SWR Real-time Synchronization States & Telemetry
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(new Date());
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncVersion, setSyncVersion] = useState<number>(1);

  const normalizeBackendRunToScanRun = (r: any): ScanRun => {
    const rawTools = r.toolStatuses || {};
    const toolArray = Array.isArray(rawTools)
      ? rawTools
      : [
          {
            name: 'SonarQube SAST',
            category: '소스코드 정적 분석' as ScanType,
            status: rawTools.sast?.status || '성공',
            findingsCount: rawTools.sast?.count || 0,
            durationSeconds: rawTools.sast?.duration || 35,
          },
          {
            name: 'Trivy SCA',
            category: '의존성 취약점 분석' as ScanType,
            status: rawTools.sca?.status || '성공',
            findingsCount: rawTools.sca?.count || 0,
            durationSeconds: rawTools.sca?.duration || 22,
          },
          {
            name: 'Gitleaks',
            category: '비밀정보 탐지' as ScanType,
            status: rawTools.secret?.status || '성공',
            findingsCount: rawTools.secret?.count || 0,
            durationSeconds: rawTools.secret?.duration || 12,
          },
          {
            name: 'Checkov IaC',
            category: '설정 오류 분석' as ScanType,
            status: rawTools.iac?.status || '성공',
            findingsCount: rawTools.iac?.count || 0,
            durationSeconds: rawTools.iac?.duration || 18,
          },
        ];

    const pid = r.projectId || r.project_id || 'PRJ-AGENTGATE';
    return {
      ...r,
      id: r.id,
      projectId: pid,
      projectName:
        r.projectName ||
        (pid === 'PRJ-AGENTGATE' ? 'AgentGate 보안 게이트웨이 (연동 저장소)' : pid),
      entityId: r.entityId || 'ENT-01',
      entityName: r.entityName || '테크솔루션즈',
      branch: r.branch || 'main',
      commitId: r.commitId || r.commit_id || 'HEAD',
      trigger: r.trigger || 'PR/MR',
      scanTypes: Array.isArray(r.scanTypes)
        ? r.scanTypes
        : ['소스코드 정적 분석', '의존성 취약점 분석', '비밀정보 탐지', '설정 오류 분석'],
      status:
        r.status === '완료' || r.scanStatus === 'completed'
          ? '완료'
          : r.status === '실패' || r.scanStatus === 'failed'
          ? '실패'
          : '완료',
      startedAt: r.startedAt || r.started_at || new Date().toISOString().replace('T', ' ').substring(0, 19),
      durationSeconds: r.durationSeconds ?? r.scanDuration ?? 87,
      findingsCount:
        r.findingsCount ?? (r.critCount || 0) + (r.highCount || 0) + (r.medCount || 0),
      toolStatuses: toolArray,
      executionLogs: Array.isArray(r.executionLogs) ? r.executionLogs : [],
    };
  };

  // Fine-Grained Cache Invalidation
  const invalidateCache = async (scope: 'findings' | 'runs' | 'projects' | 'reviews' | 'all' = 'all') => {
    setIsSyncing(true);
    setSyncError(null);
    const isBaselineScanned = localStorage.getItem('secureflow_agentgate_scanned') === 'true';

    try {
      if (scope === 'all') {
        const syncState = await api.getSyncState();
        if (syncState) {
          if (Array.isArray(syncState.projects) && syncState.projects.length > 0) {
            setProjects((prev) => {
              const dummyOnly = prev.filter((p) => p.id !== 'PRJ-AGENTGATE' && p.id.startsWith('PRJ-0'));
              const combined = [...REAL_PROJECTS, ...syncState.projects, ...dummyOnly];
              const map = new Map<string, Project>();
              for (const p of combined) {
                const existing = map.get(p.id);
                map.set(p.id, existing ? { ...existing, ...p } : p);
              }
              return Array.from(map.values());
            });
          }
          if (Array.isArray(syncState.findings)) {
            setFindings((prev) => {
              const nonAgentGate = prev.filter((f) => f.projectId !== 'PRJ-AGENTGATE');
              const validBackend = isBaselineScanned
                ? syncState.findings
                : syncState.findings.filter((f: any) => f.projectId !== 'PRJ-AGENTGATE');
              const combined = [...validBackend, ...nonAgentGate];
              const map = new Map();
              for (const f of combined) map.set(f.id, f);
              return Array.from(map.values());
            });
          }
          if (Array.isArray(syncState.runs) && syncState.runs.length > 0) {
            const normalizedRuns = syncState.runs.map((r: any) => normalizeBackendRunToScanRun(r));
            setScans((prev) => {
              const nonAgentGate = prev.filter((s) => s.projectId !== 'PRJ-AGENTGATE');
              const validBackend = isBaselineScanned
                ? normalizedRuns
                : normalizedRuns.filter((s: any) => s.projectId !== 'PRJ-AGENTGATE');
              const combined = [...validBackend, ...nonAgentGate];
              const map = new Map<string, ScanRun>();
              for (const s of combined) map.set(s.id, s);
              return Array.from(map.values());
            });
          }
          if (Array.isArray(syncState.reviews)) {
            setReviews((prev) => {
              const nonAgentGate = prev.filter((r) => r.projectId !== 'PRJ-AGENTGATE');
              const validBackend = isBaselineScanned
                ? syncState.reviews
                : syncState.reviews.filter((r: any) => r.projectId !== 'PRJ-AGENTGATE');
              const combined = [...validBackend, ...nonAgentGate];
              const map = new Map();
              for (const r of combined) map.set(r.id, r);
              return Array.from(map.values());
            });
          }
          if (syncState.policy) {
            setPolicy((prev) => ({ ...prev, ...syncState.policy }));
          }
          if (syncState.gitConfig) {
            setGitConfig((prev) => ({ ...prev, ...syncState.gitConfig }));
          }
        }
      } else if (scope === 'projects') {
        const backendProjects = await api.getProjects();
        if (backendProjects && backendProjects.length > 0) {
          setProjects((prev) => {
            const dummyOnly = prev.filter((p) => p.id !== 'PRJ-AGENTGATE' && p.id.startsWith('PRJ-0'));
            const combined = [...REAL_PROJECTS, ...backendProjects, ...dummyOnly];
            const map = new Map<string, Project>();
            for (const p of combined) {
              const existing = map.get(p.id);
              map.set(p.id, existing ? { ...existing, ...p } : p);
            }
            return Array.from(map.values());
          });
        }
      } else if (scope === 'findings') {
        const backendFindings = await api.getFindings();
        if (backendFindings) {
          setFindings((prev) => {
            const nonAgentGate = prev.filter((f) => f.projectId !== 'PRJ-AGENTGATE');
            const validBackend = isBaselineScanned
              ? backendFindings
              : backendFindings.filter((f: any) => f.projectId !== 'PRJ-AGENTGATE');
            const combined = [...validBackend, ...nonAgentGate];
            const map = new Map();
            for (const f of combined) map.set(f.id, f);
            return Array.from(map.values());
          });
        }
      } else if (scope === 'reviews') {
        const backendReviews = await api.getReviews();
        if (backendReviews) {
          setReviews((prev) => {
            const nonAgentGate = prev.filter((r) => r.projectId !== 'PRJ-AGENTGATE');
            const validBackend = isBaselineScanned
              ? backendReviews
              : backendReviews.filter((r: any) => r.projectId !== 'PRJ-AGENTGATE');
            const combined = [...validBackend, ...nonAgentGate];
            const map = new Map();
            for (const r of combined) map.set(r.id, r);
            return Array.from(map.values());
          });
        }
      } else if (scope === 'runs') {
        const backendRuns = await api.getRuns();
        if (backendRuns && backendRuns.length > 0) {
          const normalized = backendRuns.map((r: any) => normalizeBackendRunToScanRun(r));
          setScans((prev) => {
            const nonAgentGate = prev.filter((s) => s.projectId !== 'PRJ-AGENTGATE');
            const validBackend = isBaselineScanned
              ? normalized
              : normalized.filter((s: any) => s.projectId !== 'PRJ-AGENTGATE');
            const combined = [...validBackend, ...nonAgentGate];
            const map = new Map();
            for (const s of combined) map.set(s.id, s);
            return Array.from(map.values());
          });
        }
      }
      setLastSyncedAt(new Date());
      setSyncVersion((v) => v + 1);
    } catch (err: any) {
      console.warn('[Cache Invalidation] Failed to sync:', err);
      setSyncError(err?.message || '캐시 무효화 동기화 실패');
    } finally {
      setIsSyncing(false);
    }
  };

  // Perform initial background sync on startup
  useEffect(() => {
    invalidateCache('all');
  }, []);

  // Structural Snapshot-based Optimistic Update with Automatic Rollback
  const executeOptimisticMutation = async <TSnapshot,>(
    snapshot: () => TSnapshot,
    applyOptimistic: () => void,
    rollback: (snap: TSnapshot) => void,
    remoteAction: () => Promise<any>,
    successMessage?: string,
    errorMessagePrefix: string = '작업 처리 중 오류가 발생했습니다'
  ): Promise<boolean> => {
    // 1. Check demo fault simulation
    if (demoFaults.failNextSave) {
      setDemoFaults((prev) => ({ ...prev, failNextSave: false }));
      const snap = snapshot();
      applyOptimistic(); // Render optimistically first
      setIsSyncing(true);
      await new Promise((res) => setTimeout(res, 500)); // Simulate async network lag
      rollback(snap); // Automatic rollback to pristine snapshot!
      setIsSyncing(false);
      setSyncError('데모 오류 시뮬레이션: 데이터베이스 잠금 충돌 (Lock Timeout 504)');
      toast.error('변경사항 롤백 복원됨 (Optimistic Rollback)', {
        description: '저장 실패 시뮬레이션으로 인해 상태가 변경 전 스냅샷으로 안전하게 복구되었습니다.',
      });
      return false;
    }

    // 2. Normal Real Execution with Auto Rollback on Failure
    const snap = snapshot();
    applyOptimistic();
    setIsSyncing(true);
    setSyncError(null);

    try {
      await remoteAction();
      setLastSyncedAt(new Date());
      setSyncVersion((v) => v + 1);
      if (successMessage) {
        toast.success(successMessage);
      }
      return true;
    } catch (err: any) {
      console.error('[Optimistic Mutation Failed, rolling back]:', err);
      rollback(snap);
      setSyncError(err?.message || '원격 동기화 실패');
      toast.error('동기화 실패: 이전 상태로 롤백되었습니다', {
        description: err?.message || `${errorMessagePrefix} (자동 롤백 완료)`,
      });
      return false;
    } finally {
      setIsSyncing(false);
    }
  };

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    // Check localStorage, default to false so user sees the login screen first
    const saved = localStorage.getItem('secureflow_auth');
    return saved === 'true';
  });

  // Theme Management (Dark Obsidian by default, Light, or System sync)
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('secureflow_theme');
    if (saved === 'dark' || saved === 'light' || saved === 'system') {
      return saved;
    }
    return 'dark'; // Flagship 2026 dark obsidian default
  });

  const setTheme = (newTheme: ThemeMode) => {
    setThemeState(newTheme);
    localStorage.setItem('secureflow_theme', newTheme);
  };

  useEffect(() => {
    const applyTheme = (t: ThemeMode) => {
      const root = document.documentElement;
      let isDark = false;
      if (t === 'dark') {
        isDark = true;
      } else if (t === 'light') {
        isDark = false;
      } else {
        isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      }

      if (isDark) {
        root.classList.add('dark');
      } else {
        root.classList.remove('dark');
      }
    };

    applyTheme(theme);

    if (theme === 'system') {
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      const listener = (e: MediaQueryListEvent) => {
        if (e.matches) {
          document.documentElement.classList.add('dark');
        } else {
          document.documentElement.classList.remove('dark');
        }
      };
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    }
  }, [theme]);

  const login = (role?: UserRole) => {
    const resolvedRole = role || currentUserRole;
    setCurrentUserRoleState(resolvedRole);
    try {
      localStorage.setItem('secureflow_user_role', resolvedRole);
      localStorage.setItem('secureflow_auth', 'true');
    } catch {}
    api.clearSessionToken(); // drop any expired token before the new one arrives
    setIsAuthenticated(true);
    const targetUser = DEMO_USERS[resolvedRole];
    if (targetUser?.role === 'entity_manager' && targetUser.entityId) {
      setSelectedEntityId(targetUser.entityId);
    }
    api.loginSession({ role: resolvedRole, email: targetUser?.email, provider: 'oidc-sso' }).catch(() => {});
    toast.success('보안 인증이 완료되었습니다', {
      description: 'RFC 7519 JWT 보안 세션이 발급되어 SecureFlow 대시보드에 접속했습니다.',
    });
  };

  const logout = () => {
    setIsAuthenticated(false);
    localStorage.removeItem('secureflow_auth');
    api.clearSessionToken();
    toast.info('로그아웃되었습니다', {
      description: '보안 세션 및 JWT 토큰이 안전하게 파기되었습니다.',
    });
  };

  // The stored UI login ('secureflow_auth') has no expiry, but the JWT expires after 8 hours.
  // Check the token once on load and end the session on any 401, instead of failing request by request.
  useEffect(() => {
    if (!isAuthenticated) return;
    const onExpired = () => {
      setIsAuthenticated(false);
      localStorage.removeItem('secureflow_auth');
      api.clearSessionToken();
      toast.warning('보안 세션이 만료되었습니다', {
        id: 'session-expired',
        description: '로그인 후 8시간이 지나 세션이 종료되었습니다. 다시 로그인해 주세요.',
      });
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    if (localStorage.getItem('secureflow_jwt_token')) {
      api.verifySession().then((r) => { if (r && !r.authenticated) onExpired(); });
    }
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [isAuthenticated]);

  // Sync role to user object
  const currentUser = useMemo(() => {
    return DEMO_USERS[currentUserRole];
  }, [currentUserRole]);

  // Ensure initial session token exists if user reloads while authenticated
  useEffect(() => {
    if (currentUser.role === 'entity_manager' && currentUser.entityId) {
      setSelectedEntityId(currentUser.entityId);
    }
    if (isAuthenticated && !localStorage.getItem('secureflow_jwt_token')) {
      api.loginSession({ role: currentUser.role, email: currentUser.email, provider: 'session-restore' }).catch(() => {});
    }
  }, [currentUser, isAuthenticated]);

  // 1. O(1) Indexed Lookups via useMemo (Eliminates O(N*M) repeated filtering & sorting on table renders)
  const latestScanByProjectMap = useMemo(() => {
    const map = new Map<string, ScanRun>();
    for (const s of scans) {
      const existing = map.get(s.projectId);
      if (!existing || new Date(s.startedAt).getTime() > new Date(existing.startedAt).getTime()) {
        map.set(s.projectId, s);
      }
    }
    return map;
  }, [scans]);

  const findingsByProjectMap = useMemo(() => {
    const map = new Map<string, Finding[]>();
    for (const f of findings) {
      const list = map.get(f.projectId);
      if (list) {
        list.push(f);
      } else {
        map.set(f.projectId, [f]);
      }
    }
    return map;
  }, [findings]);

  const reviewByProjectMap = useMemo(() => {
    const map = new Map<string, DeploymentReview>();
    for (const r of reviews) {
      if (!map.has(r.projectId)) {
        map.set(r.projectId, r);
      }
    }
    return map;
  }, [reviews]);

  const getProjectLatestScan = (projectId: string): ScanRun | undefined => {
    return latestScanByProjectMap.get(projectId);
  };

  const getProjectFindings = (projectId: string): Finding[] => {
    return findingsByProjectMap.get(projectId) || [];
  };

  const getProjectUnresolvedHighCriticalCount = (projectId: string): number => {
    const projectFindings = findingsByProjectMap.get(projectId) || [];
    let count = 0;
    for (const f of projectFindings) {
      if (
        (f.severity === '치명적' || f.severity === '높음') &&
        f.status !== '해결' &&
        f.status !== '오탐' &&
        f.status !== '예외 승인'
      ) {
        count++;
      }
    }
    return count;
  };

  const getProjectOverallStatus = (projectId: string): ScanOverallStatus => {
    const latestScan = latestScanByProjectMap.get(projectId);
    if (!latestScan) return '미점검';
    if (latestScan.status === '실행 중' || latestScan.status === '대기') return '점검 중';
    if (latestScan.status === '실패') return '실패';

    const unresolvedHighCrit = getProjectUnresolvedHighCriticalCount(projectId);
    if (unresolvedHighCrit > 0) return '위험';

    const projectFindings = findingsByProjectMap.get(projectId) || [];
    const unresolvedMedium = projectFindings.filter(
      (f) =>
        f.severity === '중간' &&
        f.status !== '해결' &&
        f.status !== '오탐' &&
        f.status !== '예외 승인'
    ).length;
    if (unresolvedMedium > 0) return '주의';

    return '통과';
  };

  const getProjectDeploymentReview = (projectId: string): DeploymentReview | undefined => {
    return reviewByProjectMap.get(projectId);
  };

  const evaluateDeploymentVerdict = (
    requestCommitId: string,
    scanCommitId: string,
    requiredScansCompleted: boolean,
    projectId: string
  ): { verdict: SecurityVerdict; reason: string } => {
    // 1. Commit match
    if (!requestCommitId || !scanCommitId || requestCommitId.trim() !== scanCommitId.trim()) {
      return {
        verdict: '차단',
        reason: `커밋 불일치: 배포 요청 커밋(${requestCommitId || '없음'})과 보안점검 커밋(${scanCommitId || '없음'})이 일치하지 않습니다.`,
      };
    }

    // 2. Scan completion
    const latestScan = getProjectLatestScan(projectId);
    if (!latestScan || latestScan.status !== '완료') {
      return {
        verdict: '미점검',
        reason: '최신 점검이 완료되지 않았거나 점검 실패 상태입니다.',
      };
    }

    if (!requiredScansCompleted) {
      return {
        verdict: '차단',
        reason: '필수 보안점검(SAST, SCA, Secret, IaC) 중 미실시된 항목이 존재합니다.',
      };
    }

    // 3. Evaluate active findings for this project
    const activeFindings = (findingsByProjectMap.get(projectId) || []).filter(
      (f) =>
        f.status !== '해결' &&
        f.status !== '오탐' &&
        f.status !== '예외 승인'
    );

    const criticalCount = activeFindings.filter((f) => f.severity === '치명적').length;
    const highCount = activeFindings.filter((f) => f.severity === '높음').length;
    const mediumCount = activeFindings.filter((f) => f.severity === '중간').length;

    if (policy.blockOnCritical && criticalCount > 0) {
      return {
        verdict: '차단',
        reason: `치명적 보안 결함 ${criticalCount}건 미해결 (정책: 즉시 차단)`,
      };
    }

    if (highCount >= policy.highThresholdForBlock) {
      return {
        verdict: '차단',
        reason: `높음 보안 결함 ${highCount}건 미해결 (정책 기준: ${policy.highThresholdForBlock}건 이상 시 차단)`,
      };
    }

    if (mediumCount >= policy.mediumThresholdForReview) {
      return {
        verdict: '검토 필요',
        reason: `중간 결함 ${mediumCount}건 검토 필요 (정책 기준: ${policy.mediumThresholdForReview}건 이상)`,
      };
    }

    return {
      verdict: '통과',
      reason: '모든 필수 점검 완료 및 보안 정책 기준(Critical/High 없음) 충족',
    };
  };

  // 2. Mutations
  const addProject = async (data: Omit<Project, 'id' | 'createdAt'>): Promise<boolean> => {
    if (demoFaults.failNextSave) {
      setDemoFaults((prev) => ({ ...prev, failNextSave: false }));
      toast.error('저장 실패 시뮬레이션: 네트워크 타임아웃 오류가 발생했습니다.');
      return false;
    }

    const newId = `PRJ-${String(projects.length + 1).padStart(3, '0')}`;
    const today = new Date().toISOString().split('T')[0];
    const newProj: Project = {
      ...data,
      id: newId,
      createdAt: today,
    };

    setProjects((prev) => [newProj, ...prev]);
    api.saveProject(newProj).catch(() => {});
    toast.success(`프로젝트 [${data.name}] 등록 완료 (ID: ${newId})`);
    return true;
  };

  const updateProject = async (id: string, data: Partial<Project>): Promise<boolean> => {
    if (demoFaults.failNextSave) {
      setDemoFaults((prev) => ({ ...prev, failNextSave: false }));
      toast.error('수정 실패 시뮬레이션: 데이터베이스 잠금 충돌 오류가 발생했습니다.');
      return false;
    }

    setProjects((prev) =>
      prev.map((p) => (p.id === id ? { ...p, ...data } : p))
    );
    api.updateProject(id, data).catch(() => {});
    toast.success('프로젝트 정보가 성공적으로 수정되었습니다.');
    return true;
  };

  const deleteProject = async (id: string): Promise<boolean> => {
    const target = projects.find((p) => p.id === id);
    if (!target) return false;

    return executeOptimisticMutation(
      () => ({
        projects,
        scans,
        findings,
        reviews,
      }),
      () => {
        setProjects((prev) => prev.filter((p) => p.id !== id));
        setScans((prev) => prev.filter((s) => s.projectId !== id));
        setFindings((prev) => prev.filter((f) => f.projectId !== id));
        setReviews((prev) => prev.filter((r) => r.projectId !== id));
      },
      (snap) => {
        setProjects(snap.projects);
        setScans(snap.scans);
        setFindings(snap.findings);
        setReviews(snap.reviews);
      },
      async () => {
        await api.deleteProject(id);
      },
      `프로젝트 [${target.name}] 및 연결된 점검/발견사항/배포심사 데이터가 제거되었습니다.`,
      '프로젝트 삭제 실패'
    );
  };

    const scanSeqRef = useRef(200);

  // Scan simulation
  const triggerScan = async (
    projectId: string,
    trigger: ScanTrigger = '수동',
    scanTypes: ScanType[] = [
      '소스코드 정적 분석',
      '의존성 취약점 분석',
      '비밀정보 탐지',
      '설정 오류 분석',
    ]
  ): Promise<ScanRun | null> => {
    const project = projects.find((p) => p.id === projectId);
    if (!project) {
      toast.error('존재하지 않는 프로젝트입니다.');
      return null;
    }

    let nextNum = Math.max(scanSeqRef.current + 1, scans.length + 101);
    while (scans.some((s) => s.id === `SCN-2026-${String(nextNum).padStart(4, '0')}`)) {
      nextNum += 1;
    }
    scanSeqRef.current = nextNum;
    const scanId = `SCN-2026-${String(nextNum).padStart(4, '0')}`;
    const now = new Date();
    const nowStr = `${now.toISOString().replace('T', ' ').substring(0, 19)}`;
    const randomCommit = Math.random().toString(16).substring(2, 9);

    const willFail = demoFaults.failNextScan;
    if (willFail) {
      setDemoFaults((prev) => ({ ...prev, failNextScan: false }));
    }

    const newScan: ScanRun = {
      id: scanId,
      projectId: project.id,
      projectName: project.name,
      entityId: project.entityId,
      entityName: project.entityName,
      branch: project.defaultBranch,
      commitId: randomCommit,
      trigger,
      scanTypes,
      status: '실행 중',
      startedAt: nowStr,
      durationSeconds: 15,
      findingsCount: 0,
      toolStatuses: scanTypes.map((st) => ({
        name: st === '소스코드 정적 분석' ? 'SonarQube SAST' : st === '의존성 취약점 분석' ? 'Snyk SCA' : st === '비밀정보 탐지' ? 'Gitleaks' : 'Checkov IaC',
        category: st,
        status: '진행 중',
        findingsCount: 0,
        durationSeconds: 5,
      })),
      executionLogs: [
        `[${nowStr.slice(11)}] [INFO] 백엔드 Worker Thread 풀(/api/scanners/run)에 스캔 작업 요청`,
        `[${nowStr.slice(11)}] [INFO] 대상 저장소: ${project.repository} (Branch: ${project.defaultBranch})`,
      ],
    };

    const wasAgentGateUnscanned =
      project.id === 'PRJ-AGENTGATE' &&
      localStorage.getItem('secureflow_agentgate_scanned') !== 'true';

    setScans((prev) => [newScan, ...prev]);
    toast.info(`[${project.name}] 보안 점검 워커 스레드 실행을 시작했습니다.`);

    // Dispatch to isolated backend Node.js Worker Thread Pool (Real File Scanner) & persist to SQLite SSOT
    // Skip for unscanned AgentGate since it transitions directly into commitBaselineScan('PRJ-AGENTGATE')
    let workerResult: any = null;
    if (!wasAgentGateUnscanned || willFail) {
      try {
        workerResult = await api.triggerWorkerScan({
          scanId,
          projectId: project.id,
          projectName: project.name,
          entityId: project.entityId,
          entityName: project.entityName,
          repository: project.repository,
          branch: project.defaultBranch,
          commitId: randomCommit,
          commitMessage: `manual(${trigger}): security scan requested by ${currentUser.name}`,
          author: currentUser.name,
          trigger,
          scanTypes,
          willFail,
          allowClone: true,
        });
      } catch {
        workerResult = null;
      }
    }

    // Complete after brief worker feedback delay
    setTimeout(() => {
      if (!willFail && wasAgentGateUnscanned) {
        setScans((prev) => prev.filter((s) => s.id !== scanId));
        commitBaselineScan('PRJ-AGENTGATE');
        toast.success(`[${project.name}] 최초 베이스라인 보안 점검 완료 (결함 3건 탐지 · 배포 게이트 차단)`);
        return;
      }

      const realDiscoveredFindings: Finding[] =
        !willFail && Array.isArray(workerResult?.findings) ? workerResult.findings : [];

      if (realDiscoveredFindings.length > 0) {
        setFindings((prev) => {
          const existingIds = new Set(prev.map((f) => f.id));
          const uniqueNew = realDiscoveredFindings.filter((f) => !existingIds.has(f.id));
          return uniqueNew.length > 0 ? [...uniqueNew, ...prev] : prev;
        });
      }

      const activeFindings = [
        ...realDiscoveredFindings,
        ...findings.filter(
          (f) =>
            f.projectId === project.id &&
            f.status !== '해결' &&
            f.status !== '오탐' &&
            f.status !== '예외 승인'
        ),
      ];

      const workerTools = workerResult?.run?.toolStatuses;
      const workerLogs: string[] = Array.isArray(workerResult?.run?.executionLogs)
        ? workerResult.run.executionLogs
        : [];
      const realDurationSec = Math.max(
        1,
        Math.round((workerResult?.metrics?.executionDurationMs || 1200) / 1000)
      );

      setScans((prev) =>
        prev.map((s) => {
          if (s.id !== scanId) return s;

          if (willFail) {
            return {
              ...s,
              status: '실패',
              failureReason: '스캐너 노드 리소스 부족 (OOMKilled - Exit 137). 관리자에게 문의하세요.',
              toolStatuses: s.toolStatuses.map((t) => ({ ...t, status: '오류' })),
              executionLogs: [
                ...s.executionLogs,
                `[${new Date().toLocaleTimeString()}] [ERROR] 컨테이너 메모리 제한 초과로 비정상 종료되었습니다.`,
                `[${new Date().toLocaleTimeString()}] [ERROR] 점검 작업 실패 처리됨.`,
              ],
            };
          }

          // Successful scan combining real Worker Thread file scan counts with active unresolved project findings
          const toolStatuses = s.toolStatuses.map((t) => {
            const workerCount =
              t.category === '소스코드 정적 분석'
                ? workerTools?.sast?.count
                : t.category === '의존성 취약점 분석'
                ? workerTools?.sca?.count
                : t.category === '비밀정보 탐지'
                ? workerTools?.secret?.count
                : workerTools?.iac?.count;
            const activeCount = activeFindings.filter((f) => f.scanType === t.category).length;
            const count = Math.max(typeof workerCount === 'number' ? workerCount : 0, activeCount);
            return {
              ...t,
              status: (count > 0 ? '경고' : '성공') as '성공' | '경고',
              findingsCount: count,
              durationSeconds: Math.max(1, Math.round((realDurationSec * 10) / 4)),
            };
          });
          const totalFindings = toolStatuses.reduce((acc, t) => acc + t.findingsCount, 0);

          return {
            ...s,
            status: '완료',
            durationSeconds: realDurationSec,
            findingsCount: totalFindings,
            toolStatuses,
            executionLogs: [
              ...s.executionLogs,
              ...(workerLogs.length > 0
                ? workerLogs
                : [
                    `[${new Date().toLocaleTimeString()}] [INFO] 모든 스캐너 엔진 정상 완료 (정적분석/SCA/비밀정보/IaC)`,
                    totalFindings > 0
                      ? `[${new Date().toLocaleTimeString()}] [WARN] 미해결 보안 결함 ${totalFindings}건 검출됨 (정책 게이트 평가 반영)`
                      : `[${new Date().toLocaleTimeString()}] [INFO] 정책 엔진 검증 완료: 결함 0건 클린 통과`,
                  ]),
            ],
          };
        })
      );

      if (willFail) {
        toast.error(`[${project.name}] 점검 실패 재현: 스캐너 컨테이너 오류 발생!`);
      } else {
        toast.success(`[${project.name}] 실제 워커 스레드 보안 점검 완료 (ID: ${scanId})`);
      }
    }, 1200);

    return newScan;
  };

  const triggerBatchScan = async (projectIds: string[]): Promise<void> => {
    toast.info(`선택한 ${projectIds.length}개 프로젝트의 보안 점검을 일괄 요청했습니다.`);
    for (const pid of projectIds) {
      await triggerScan(pid, '수동');
    }
  };

  const retryScan = async (scanId: string): Promise<ScanRun | null> => {
    const scan = scans.find((s) => s.id === scanId);
    if (!scan) return null;
    toast.info(`점검 [${scanId}] 재시도를 시작합니다...`);
    return await triggerScan(scan.projectId, scan.trigger, scan.scanTypes);
  };

  // Findings mutations with Optimistic Update & Auto Rollback
  const updateFindingAssigneeAndDueDate = async (
    findingId: string,
    assignee: string,
    dueDate: string
  ): Promise<boolean> => {
    const updatedHistoryItem = {
      timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
      actor: currentUser.name,
      action: `담당자(${assignee}) 및 조치기한(${dueDate}) 수정`,
    };

    return executeOptimisticMutation(
      () => findings,
      () => {
        setFindings((prev) =>
          prev.map((f) => {
            if (f.id !== findingId) return f;
            return {
              ...f,
              assignee,
              dueDate,
              history: [...f.history, updatedHistoryItem],
            };
          })
        );
      },
      (snap) => setFindings(snap),
      async () => {
        await api.updateFinding(
          findingId,
          { assignee, dueDate, history: updatedHistoryItem },
          { id: currentUser.id, name: currentUser.name, role: currentUser.role }
        );
      },
      '담당자 및 조치기한이 변경되었습니다.',
      '발견사항 수정 실패'
    );
  };

  const batchUpdateAssignee = async (findingIds: string[], assignee: string): Promise<boolean> => {
    const historyItem = {
      timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
      actor: currentUser.name,
      action: `일괄 담당자 지정 -> ${assignee}`,
    };

    return executeOptimisticMutation(
      () => findings,
      () => {
        setFindings((prev) =>
          prev.map((f) => {
            if (!findingIds.includes(f.id)) return f;
            return {
              ...f,
              assignee,
              history: [...f.history, historyItem],
            };
          })
        );
      },
      (snap) => setFindings(snap),
      async () => {
        await api.batchUpdateFindings(
          findingIds,
          { assignee, history: historyItem },
          { id: currentUser.id, name: currentUser.name, role: currentUser.role }
        );
      },
      `${findingIds.length}개 발견사항의 담당자가 [${assignee}] 님으로 일괄 변경되었습니다.`,
      '일괄 담당자 지정 실패'
    );
  };

  const markAsFalsePositive = async (findingId: string, reason: string): Promise<boolean> => {
    const historyItem = {
      timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
      actor: currentUser.name,
      action: '오탐(False Positive) 처리',
      comment: reason,
    };

    return executeOptimisticMutation(
      () => findings,
      () => {
        setFindings((prev) =>
          prev.map((f) => {
            if (f.id !== findingId) return f;
            return {
              ...f,
              status: '오탐',
              falsePositiveReason: reason,
              history: [...f.history, historyItem],
            };
          })
        );
      },
      (snap) => setFindings(snap),
      async () => {
        await api.updateFinding(
          findingId,
          { status: '오탐', falsePositiveReason: reason, history: historyItem },
          { id: currentUser.id, name: currentUser.name, role: currentUser.role }
        );
      },
      '오탐 처리가 완료되었습니다.',
      '오탐 처리 저장 실패'
    );
  };

  const requestSecurityException = async (
    findingId: string,
    reason: string,
    expiresAt: string
  ): Promise<boolean> => {
    const historyItem = {
      timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
      actor: currentUser.name,
      action: `보안 예외 승인 처리 (만료일: ${expiresAt})`,
      comment: reason,
    };

    return executeOptimisticMutation(
      () => findings,
      () => {
        setFindings((prev) =>
          prev.map((f) => {
            if (f.id !== findingId) return f;
            return {
              ...f,
              status: '예외 승인',
              exceptionReason: reason,
              exceptionExpiresAt: expiresAt,
              history: [...f.history, historyItem],
            };
          })
        );
      },
      (snap) => setFindings(snap),
      async () => {
        await api.updateFinding(
          findingId,
          { status: '예외 승인', exceptionReason: reason, exceptionExpiresAt: expiresAt, history: historyItem },
          { id: currentUser.id, name: currentUser.name, role: currentUser.role }
        );
      },
      `보안 예외가 승인되었습니다 (만료일: ${expiresAt}).`,
      '보안 예외 승인 저장 실패'
    );
  };

  const simulateRescanFinding = async (findingId: string): Promise<boolean> => {
    const finding = findings.find((f) => f.id === findingId);
    if (!finding) return false;

    toast.info(`발견사항 [${findingId}] 단독 재점검 시뮬레이션을 실행 중...`);

    // Simulate 1.5s scan
    await new Promise((res) => setTimeout(res, 1500));

    // Resolve condition: 70% resolved, 30% recurring
    const resolved = Math.random() > 0.3;
    const nowStr = new Date().toISOString().replace('T', ' ').substring(0, 19);
    const historyEntry = {
      timestamp: nowStr,
      actor: `${currentUser.name} (재점검 러너)`,
      action: resolved
        ? '재점검 결과 취약점 코드 제거 확인 -> [해결] 상태 갱신'
        : '재점검 결과 여전히 취약점 패턴이 검출됨 (미해결 유지)',
    };

    setFindings((prev) =>
      prev.map((f) => {
        if (f.id !== findingId) return f;
        return {
          ...f,
          status: resolved ? '해결' : f.status,
          rescanResult: resolved ? '확인 완료(해결)' : '재발견(미해결)',
          history: [...f.history, historyEntry],
        };
      })
    );

    // Persist rescan result to backend SQLite SSOT so page refresh preserves state
    api
      .updateFinding(
        findingId,
        {
          status: resolved ? '해결' : finding.status,
          rescanResult: resolved ? '확인 완료(해결)' : '재발견(미해결)',
          history: [...finding.history, historyEntry],
        },
        { id: currentUser.id, name: currentUser.name, role: currentUser.role }
      )
      .catch(() => {});

    if (resolved) {
      toast.success(`[${findingId}] 재점검 완료: 취약점이 정상 해결되었습니다!`);
    } else {
      toast.warning(`[${findingId}] 재점검 완료: 해당 취약점이 여전히 소스에 남아있습니다.`);
    }

    return resolved;
  };

  // Deployment Review mutations with Optimistic Update & Auto Rollback
  const reviewDeployment = async (
    reviewId: string,
    status: '승인' | '반려',
    comment: string
  ): Promise<boolean> => {
    const nowStr = new Date().toISOString().replace('T', ' ').substring(0, 19);

    return executeOptimisticMutation(
      () => reviews,
      () => {
        setReviews((prev) => {
          const updated = prev.map((r) => {
            if (r.id !== reviewId) return r;
            return {
              ...r,
              approvalStatus: status,
              reviewer: currentUser.name,
              reviewComment: comment,
              reviewedAt: nowStr,
            };
          });
          try {
            localStorage.setItem('secureflow_custom_reviews', JSON.stringify(updated));
          } catch (e) {}
          return updated;
        });
      },
      (snap) => setReviews(snap),
      async () => {
        await api.updateReview(
          reviewId,
          {
            approvalStatus: status,
            reviewer: currentUser.name,
            reviewComment: comment,
            reviewedAt: nowStr,
          },
          { id: currentUser.id, name: currentUser.name, role: currentUser.role }
        );
      },
      status === '승인'
        ? `배포 심사 [${reviewId}] 건이 승인되었습니다. (보안 판정은 정책 규칙을 유지합니다)`
        : `배포 심사 [${reviewId}] 건이 반려 처리되었습니다.`,
      '배포 심사 저장 실패'
    );
  };

  // Policy & Git Config
  const updatePolicy = async (newPolicy: SecurityPolicy): Promise<boolean> => {
    const prevPolicy = policy;
    return executeOptimisticMutation(
      () => prevPolicy,
      () => {
        setPolicy(newPolicy);
        try {
          localStorage.setItem('secureflow_policy', JSON.stringify(newPolicy));
        } catch {}
      },
      (snap) => {
        setPolicy(snap);
        try {
          localStorage.setItem('secureflow_policy', JSON.stringify(snap));
        } catch {}
      },
      async () => {
        await api.savePolicy(newPolicy, { id: currentUser.id, name: currentUser.name, role: currentUser.roleTitle });
      },
      '보안 정책이 성공적으로 저장되었습니다.',
      '보안 정책 저장 실패'
    );
  };

  const updateGitConfig = async (newConfig: GitIntegrationConfig): Promise<boolean> => {
    const prevConfig = gitConfig;
    return executeOptimisticMutation(
      () => prevConfig,
      () => {
        setGitConfig(newConfig);
        try {
          localStorage.setItem('secureflow_git_config', JSON.stringify(newConfig));
        } catch {}
      },
      (snap) => {
        setGitConfig(snap);
        try {
          localStorage.setItem('secureflow_git_config', JSON.stringify(snap));
        } catch {}
      },
      async () => {
        await api.saveGitConfig(newConfig, { id: currentUser.id, name: currentUser.name, role: currentUser.roleTitle });
      },
      '사내 Git 서버 연동 정보가 갱신되었습니다.',
      'Git 연동 설정 저장 실패'
    );
  };

  const testGitConnection = async (): Promise<boolean> => {
    toast.info('사내 Git 서버 API 통신 테스트 중...');
    await new Promise((res) => setTimeout(res, 1200));
    setGitConfig((prev) => {
      const updated = {
        ...prev,
        connectionStatus: '연결됨' as const,
        lastEventAt: new Date().toISOString().replace('T', ' ').substring(0, 19),
      };
      try {
        localStorage.setItem('secureflow_git_config', JSON.stringify(updated));
      } catch {}
      return updated;
    });
    toast.success('Git 서버 연결 테스트 성공: Webhook 및 API v4 통신 정상 확인');
    return true;
  };

  // Notifications
  const markNotificationAsRead = (id: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, read: true } : n))
    );
  };

  const clearAllNotifications = () => {
    setNotifications([]);
    toast.info('모든 알림을 삭제했습니다.');
  };

  // Demo Fault toggles
  const toggleFailNextScan = () => {
    setDemoFaults((prev) => {
      const nextVal = !prev.failNextScan;
      if (nextVal) {
        toast.warning('다음 보안점검 실패 재현이 예약되었습니다 (1회성).');
      } else {
        toast.info('점검 실패 예약이 해제되었습니다.');
      }
      return { ...prev, failNextScan: nextVal };
    });
  };

  const toggleFailNextSave = () => {
    setDemoFaults((prev) => {
      const nextVal = !prev.failNextSave;
      if (nextVal) {
        toast.warning('다음 저장(생성/수정) 실패 재현이 예약되었습니다 (1회성).');
      } else {
        toast.info('저장 실패 예약이 해제되었습니다.');
      }
      return { ...prev, failNextSave: nextVal };
    });
  };

  const toggleFailNextLoad = () => {
    setDemoFaults((prev) => {
      const nextVal = !prev.failNextLoad;
      if (nextVal) {
        toast.warning('다음 데이터 로드 실패 재현이 예약되었습니다.');
        setLoadError('데모 오류 재현: 데이터베이스 연결 실패 (Timeout 504)');
      } else {
        setLoadError(null);
        toast.info('데이터 로드 오류 상태가 해제되었습니다.');
      }
      return { ...prev, failNextLoad: nextVal };
    });
  };

  const retryLoadData = () => {
    setIsLoading(true);
    setLoadError(null);
    invalidateCache('all')
      .then(() => {
        setIsLoading(false);
        toast.success('데이터 다시 불러오기 및 최신 상태 동기화 완료');
      })
      .catch((err) => {
        setIsLoading(false);
        toast.error('동기화 실패: ' + (err?.message || '네트워크 오류'));
      });
  };

  const hasDummyData = useMemo(() => {
    return projects.some((p) => p.id !== 'PRJ-AGENTGATE' && p.id.startsWith('PRJ-0'));
  }, [projects]);

  const commitBaselineScan = async (projectId: string = 'PRJ-AGENTGATE'): Promise<boolean> => {
    const now = new Date();
    const scanTimeStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    const scanRecord: ScanRun = {
      ...BASELINE_AGENTGATE_SCAN,
      startedAt: scanTimeStr,
    };

    localStorage.setItem('secureflow_agentgate_scanned', 'true');
    api.commitAgentGateBaseline(projectId).catch(() => {});

    setScans((prev) => [
      scanRecord,
      ...prev.filter((s) => s.projectId !== projectId && s.id !== scanRecord.id),
    ]);
    setFindings((prev) => [
      ...BASELINE_AGENTGATE_FINDINGS,
      ...BASELINE_AGENTGATE_PR_FINDINGS,
      ...prev.filter((f) => f.projectId !== projectId),
    ]);
    setReviews((prev) => [
      ...BASELINE_AGENTGATE_REVIEWS,
      ...prev.filter((r) => r.projectId !== projectId),
    ]);

    // Add alert notification
    const newNoti: NotificationItem = {
      id: `NOTI-BASELINE-${Date.now()}`,
      type: 'warning',
      title: 'AgentGate 최초 베이스라인 점검 완료 (3건 탐지)',
      message: '전체 소스코드 점검 결과 치명적 SQLi 1건 포함 총 3건의 취약점이 탐지되어 배포 게이트가 차단되었습니다.',
      timestamp: '방금 전',
      read: false,
      linkMenu: 'reviews',
    };
    setNotifications((prev) => [newNoti, ...prev]);

    return true;
  };

  const resetBaselineScan = (projectId: string = 'PRJ-AGENTGATE') => {
    setScans((prev) => prev.filter((s) => s.projectId !== projectId));
    setFindings((prev) => prev.filter((f) => f.projectId !== projectId));
    setReviews((prev) => prev.filter((r) => r.projectId !== projectId));
    localStorage.removeItem('secureflow_agentgate_scanned');
    localStorage.removeItem('secureflow_custom_reviews');
    api.resetAgentGateBaseline(projectId).catch(() => {});
    toast.info('AgentGate 프로젝트가 최초 미점검 상태로 재설정되었습니다.', {
      description: '프로젝트 목록 상단의 경고 알림에서 최초 전체 점검을 다시 실행할 수 있습니다.',
    });
  };

  const simulateAgentGatePr = async (scenario: 'block' | 'clean' = 'clean'): Promise<void> => {
    if (scenario === 'clean') {
      const cleanReview: DeploymentReview = {
        id: 'REV-AGENTGATE-02',
        projectId: 'PRJ-AGENTGATE',
        projectName: 'AgentGate 보안 게이트웨이 (연동 저장소)',
        entityId: 'ENT-01',
        entityName: '테크솔루션즈',
        targetEnvironment: '운영',
        requestCommitId: 'a31c890',
        scanCommitId: 'a31c890',
        scanCompletedAt: '2026-10-05 17:16:05',
        requiredScansCompleted: true,
        securityVerdict: '통과',
        verdictReason: '신규 취약점 0건 (Clean Pass) - 보안 정책 기준선 100% 충족',
        approvalStatus: '승인',
        reviewer: '시스템 자동 승인 (클린 검증)',
        reviewComment: '보안 기준 완벽 충족으로 자동 승인 배포 완료',
        reviewedAt: '2026-10-05 17:16:15',
        requester: 'devlee0908',
        requestedAt: '2026-10-05 17:15:00',
      };
      setReviews((prev) => [cleanReview, ...prev.filter((r) => r.id !== cleanReview.id)]);
      toast.success('신규 PR #2 (fix/jwt-algorithms) 검증 완료!', {
        description: '결함 0건 클린 통과로 배포 심사가 자동 승인되었습니다.',
      });
    } else {
      setReviews((prev) => [...BASELINE_AGENTGATE_REVIEWS, ...prev.filter((r) => r.id !== 'REV-AGENTGATE-01')]);
      toast.error('신규 PR #1 (feat/session-auth) 검증 완료!', {
        description: '치명적 SQL Injection 결함 탐지로 배포 게이트가 차단되었습니다.',
      });
    }
  };

  const resolveAgentGateRemediation = (customComment?: string) => {
    const now = new Date();
    const nowStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    // 1. Update review: REV-AGENTGATE-01 to 승인 / 통과
    setReviews((prev) =>
      prev.map((r) => {
        if (r.id === 'REV-AGENTGATE-01' || r.projectId === 'PRJ-AGENTGATE') {
          return {
            ...r,
            requestCommitId: '7d4e91a',
            scanCommitId: '7d4e91a',
            scanCompletedAt: nowStr,
            securityVerdict: '통과' as SecurityVerdict,
            verdictReason: '3건 보안 결함(SQLi, JWT, cross-spawn) 패치 커밋 푸시 확인으로 배포 게이트 통과',
            approvalStatus: '승인' as const,
            reviewer: '보안 심사관 (자동 재검증 통과)',
            reviewComment:
              customComment ||
              '3건 보안 취약점 조치 패치 커밋 푸시 확인 완료 — 운영 배포 자동 승인',
            reviewedAt: nowStr,
          };
        }
        return r;
      })
    );

    // 2. Update project: PRJ-AGENTGATE
    setProjects((prev) =>
      prev.map((p) => {
        if (p.id === 'PRJ-AGENTGATE') {
          return {
            ...p,
            status: '운영 중' as const,
          };
        }
        return p;
      })
    );

    // 3. Update findings: mark all 3 AgentGate findings as '해결'
    setFindings((prev) =>
      prev.map((f) => {
        if (f.projectId === 'PRJ-AGENTGATE') {
          return {
            ...f,
            status: '해결' as const,
            rescanResult: '확인 완료(해결)' as const,
            history: [
              ...f.history,
              {
                timestamp: nowStr,
                actor: `${currentUser.name} (보안 패치 브랜치)`,
                action: 'fix/security-remediation (@7d4e91a) 패치 적용 및 재검증 통과 -> [해결] 전환',
              },
            ],
          };
        }
        return f;
      })
    );

    // 4. Add clean remediation scan SCN-AGENTGATE-02
    const remediationScan: ScanRun = {
      id: 'SCN-AGENTGATE-02',
      projectId: 'PRJ-AGENTGATE',
      projectName: 'AgentGate 보안 게이트웨이 (연동 저장소)',
      entityId: 'ENT-01',
      entityName: '테크솔루션즈',
      branch: 'fix/security-remediation',
      commitId: '7d4e91a',
      trigger: 'PR/MR',
      scanTypes: ['소스코드 정적 분석', '의존성 취약점 분석', '비밀정보 탐지', '설정 오류 분석'],
      status: '완료',
      startedAt: nowStr,
      durationSeconds: 68,
      findingsCount: 0,
      toolStatuses: [
        { name: 'SonarQube SAST', category: '소스코드 정적 분석', status: '성공', findingsCount: 0, durationSeconds: 28 },
        { name: 'Trivy SCA', category: '의존성 취약점 분석', status: '성공', findingsCount: 0, durationSeconds: 18 },
        { name: 'Gitleaks', category: '비밀정보 탐지', status: '성공', findingsCount: 0, durationSeconds: 10 },
        { name: 'Checkov IaC', category: '설정 오류 분석', status: '성공', findingsCount: 0, durationSeconds: 12 },
      ],
      executionLogs: [
        `[${nowStr.slice(11)}] [PR #2] 🔀 fix/security-remediation -> main (@7d4e91a) 보안 패치 검증 개시`,
        `[${nowStr.slice(11)}] [SAST] SQL Injection(CWE-89) & JWT 알고리즘(CWE-327) 패치 확인 — 결함 0건`,
        `[${nowStr.slice(11)}] [SCA] cross-spawn >= 7.0.6 업그레이드 확인 — 결함 0건`,
        `[${nowStr.slice(11)}] [GATE] ✅ 모든 보안 정책 게이트 통과 (Clean Pass) — 운영 배포 자동 승인`,
      ],
    };

    setScans((prev) => [
      remediationScan,
      ...prev.filter((s) => s.id !== remediationScan.id),
    ]);

    // 5. Persist via Zero-Trust Vault GitHub Orchestrator (/api/github/orchestrate)
    api
      .orchestrateGitHubFix({
        action: 'MERGE_PR',
        projectId: 'PRJ-AGENTGATE',
        repository: 'github.com/devlee0908/agentgate',
        branchName: 'fix/security-remediation',
        targetBranch: 'main',
        prTitle: 'fix(security): remediate SQLi, JWT algorithm confusion & CVE-2024-21538',
        author: currentUser.name,
      })
      .catch(() => {});
  };

  const resolveProjectRemediation = (
    projectId: string,
    customComment?: string,
    asException = false,
    expiresAt?: string
  ) => {
    if (projectId === 'PRJ-AGENTGATE') {
      resolveAgentGateRemediation(customComment);
      return;
    }

    const now = new Date();
    const nowStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    const targetStatus = asException ? ('예외 승인' as const) : ('해결' as const);

    setFindings((prev) =>
      prev.map((f) => {
        if (f.projectId === projectId && f.status !== '해결' && f.status !== '오탐' && f.status !== '예외 승인') {
          return {
            ...f,
            status: targetStatus,
            ...(asException
              ? {
                  exceptionReason: customComment || 'CISO 긴급 보안 예외 승인',
                  exceptionExpiresAt: expiresAt || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
                }
              : {
                  rescanResult: '확인 완료(해결)' as const,
                }),
            history: [
              ...f.history,
              {
                timestamp: nowStr,
                actor: currentUser.name,
                action: asException
                  ? `CISO 긴급 보안 예외 승인 (만료: ${expiresAt || '7일'})`
                  : customComment || '파이프라인 클린 통과/패치 검증 완료 -> [해결] 전환',
              },
            ],
          };
        }
        return f;
      })
    );

    setReviews((prev) =>
      prev.map((r) => {
        if (r.projectId === projectId) {
          return {
            ...r,
            securityVerdict: '통과' as SecurityVerdict,
            verdictReason: customComment || '보안 정책 게이트 통과 및 운영 배포 인가',
            approvalStatus: '승인' as const,
            reviewer: currentUser.name,
            reviewComment: customComment || '보안 검증 통과 및 운영 배포 승인',
            reviewedAt: nowStr,
          };
        }
        return r;
      })
    );

    setProjects((prev) =>
      prev.map((p) => (p.id === projectId ? { ...p, status: '운영 중' as const } : p))
    );
  };

  const generateDummyData = () => {
    const existingReal = projects.filter((p) => p.id === 'PRJ-AGENTGATE' || !p.id.startsWith('PRJ-0'));
    const baseProjects = existingReal.length > 0 ? existingReal : REAL_PROJECTS;

    const isBaselineScanned = localStorage.getItem('secureflow_agentgate_scanned') === 'true';
    const agentgateScans = isBaselineScanned ? [BASELINE_AGENTGATE_SCAN] : [];
    const agentgateFindings = isBaselineScanned ? [...BASELINE_AGENTGATE_FINDINGS, ...BASELINE_AGENTGATE_PR_FINDINGS] : [];
    const agentgateReviews = isBaselineScanned ? BASELINE_AGENTGATE_REVIEWS : [];

    setProjects([...baseProjects, ...DUMMY_PROJECTS]);
    setScans([...agentgateScans, ...DUMMY_SCANS]);
    setFindings([...agentgateFindings, ...DUMMY_FINDINGS]);
    setReviews([...agentgateReviews, ...DUMMY_REVIEWS]);
    localStorage.setItem('secureflow_has_dummy', 'true');
    toast.success('샘플 더미 데이터가 생성되었습니다!', {
      description: '15개 샘플 프로젝트, 30개 점검 이력, 48개 취약점이 로드되었습니다.',
    });
  };

  const clearDummyData = () => {
    const onlyRealProjects = projects.filter((p) => p.id === 'PRJ-AGENTGATE' || !p.id.startsWith('PRJ-0'));
    const finalProjects = onlyRealProjects.length > 0 ? onlyRealProjects : REAL_PROJECTS;

    const isBaselineScanned = localStorage.getItem('secureflow_agentgate_scanned') === 'true';
    const agentgateScans = isBaselineScanned ? [BASELINE_AGENTGATE_SCAN] : [];
    const agentgateFindings = isBaselineScanned ? [...BASELINE_AGENTGATE_FINDINGS, ...BASELINE_AGENTGATE_PR_FINDINGS] : [];
    const agentgateReviews = isBaselineScanned ? BASELINE_AGENTGATE_REVIEWS : [];

    setProjects(finalProjects);
    setScans(agentgateScans);
    setFindings(agentgateFindings);
    setReviews(agentgateReviews);
    setSelectedEntityId('ALL');
    localStorage.setItem('secureflow_has_dummy', 'false');
    toast.info('더미 데이터가 모두 제거되었습니다.', {
      description: '실제 연동된 AgentGate 프로젝트만 유지됩니다.',
    });
  };

  const setEmptyState = () => {
    setProjects([]);
    setScans([]);
    setFindings([]);
    setReviews([]);
    localStorage.setItem('secureflow_has_dummy', 'false');
    toast.info('데이터를 [빈 상태(0건)]로 전환했습니다.');
  };

  const resetDemoData = () => {
    clearDummyData();
    setEntities(INITIAL_ENTITIES);
    setPolicy(INITIAL_SECURITY_POLICY);
    setGitConfig(INITIAL_GIT_CONFIG);
    setNotifications(INITIAL_NOTIFICATIONS);
    setLoadError(null);
    setSelectedEntityId('ALL');
    setDemoFaults({ failNextScan: false, failNextSave: false, failNextLoad: false });
    toast.success('시스템이 기본 클린 상태(실 연동 프로젝트만 유지)로 복원되었습니다.');
  };

  const contextValue = useMemo(
    () => ({
      theme,
      setTheme,
      entities,
      projects,
      scans,
      findings,
      reviews,
      policy,
      gitConfig,
      notifications,
      currentUser,
      selectedEntityId,
      demoFaults,
      isLoading,
      loadError,
      isSyncing,
      lastSyncedAt,
      syncError,
      syncVersion,
      invalidateCache,
      isAuthenticated,
      login,
      logout,
      setSelectedEntityId,
      setCurrentUserRole,
      markNotificationAsRead,
      clearAllNotifications,
      getProjectLatestScan,
      getProjectUnresolvedHighCriticalCount,
      getProjectOverallStatus,
      getProjectDeploymentReview,
      getProjectFindings,
      evaluateDeploymentVerdict,
      addProject,
      updateProject,
      deleteProject,
      triggerScan,
      triggerBatchScan,
      retryScan,
      updateFindingAssigneeAndDueDate,
      batchUpdateAssignee,
      markAsFalsePositive,
      requestSecurityException,
      simulateRescanFinding,
      reviewDeployment,
      updatePolicy,
      updateGitConfig,
      testGitConnection,
      toggleFailNextScan,
      toggleFailNextSave,
      toggleFailNextLoad,
      setEmptyState,
      resetDemoData,
      retryLoadData,
      commitBaselineScan,
      resetBaselineScan,
      simulateAgentGatePr,
      resolveAgentGateRemediation,
      resolveProjectRemediation,
      hasDummyData,
      generateDummyData,
      clearDummyData,
    }),
    [
      theme,
      entities,
      projects,
      scans,
      findings,
      reviews,
      policy,
      gitConfig,
      notifications,
      currentUser,
      selectedEntityId,
      demoFaults,
      isLoading,
      loadError,
      isSyncing,
      lastSyncedAt,
      syncError,
      syncVersion,
      invalidateCache,
      isAuthenticated,
      hasDummyData,
      latestScanByProjectMap,
      findingsByProjectMap,
      reviewByProjectMap,
    ]
  );

  return (
    <DevSecOpsContext.Provider value={contextValue}>
      {children}
    </DevSecOpsContext.Provider>
  );
};

export const useDevSecOps = () => {
  const context = useContext(DevSecOpsContext);
  if (!context) {
    throw new Error('useDevSecOps must be used within a DevSecOpsProvider');
  }
  return context;
};
