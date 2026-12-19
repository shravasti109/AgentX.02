export type AppView =
  | 'overview'
  | 'map'
  | 'intake'
  | 'cases'
  | 'fraud'
  | 'weather'
  | 'architecture';

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  role: string;
  reliabilityScore: number;
  warningsCount: number;
  verifiedReportsCount: number;
  flaggedReportsCount: number;
}

export interface DetectedObject {
  label: string;
  confidence: number;
  bbox?: number[];
  source?: string;
}

export interface AgentTraceStep {
  step: string;
  status: string;
  summary: string;
  confidence: number;
  timestamp: string;
}

export interface IncidentCluster {
  id: number;
  clusterKey: string;
  title: string;
  locationName: string;
  wardName: string;
  h3Cell: string;
  h3Polygon: Array<{ lat: number; lng: number }>;
  category: string;
  subcategory: string;
  responsibleDepartment: string;
  secondaryDepartments: string[];
  centerLat: number;
  centerLng: number;
  reportCount: number;
  severityScore: number;
  riskLevel: 'low' | 'moderate' | 'high' | 'critical';
  status: 'open' | 'assigned' | 'in_progress' | 'awaiting_approval' | 'resolved' | 'disputed';
  aiReasoning: string;
  aiConfidence: number;
  infrastructureContext: string;
  weatherRiskNote: string;
  agentTrace: AgentTraceStep[];
  assignedOfficer: string;
  deadlineAt: string | null;
  escalated: boolean;
  beforeImageUrl?: string | null;
  afterImageUrl?: string | null;
  latestReview?: ResolutionReview | null;
  createdAt: string;
  updatedAt: string;
}

export interface ComplaintItem {
  id: number;
  trackingCode: string;
  reporterName: string;
  reporterEmail: string;
  title: string;
  description: string;
  language: string;
  severity: string;
  urgency: string;
  sourceChannel: string;
  fraudStatus: 'clean' | 'warning' | 'flagged';
  fraudScore: number;
  fraudReasons: string[];
  aiSummary: string;
  aiDetectedObjects: DetectedObject[];
  groupMatchReason: string;
  createdAt: string;
}

export interface EvidenceImage {
  id: number;
  complaintId: number | null;
  stage: 'complaint' | 'resolution';
  imageUrl: string;
  perceptualHash: string;
  exifMismatch: boolean;
  detectedObjects: DetectedObject[];
  redactionNotes: string;
  duplicateOfImageId: number | null;
  similarityToMatch: number | null;
  distanceToMatchMeters: number | null;
  createdAt: string;
}

export interface ResolutionReview {
  id: number;
  clusterId: number;
  submittedByUid: string;
  submittedByEmail: string;
  notes: string;
  afterImageUrl: string;
  problemStillVisible: boolean;
  locationMatches: boolean;
  completenessPct: number;
  aiVerdict: string;
  aiExplanation: string;
  aiConfidence: number;
  remainingDefects: string[];
  humanApprovalStatus: 'pending' | 'approved' | 'rejected' | 'disputed';
  approvedByEmail: string | null;
  approvedAt: string | null;
  citizenFeedback: string | null;
  citizenDisputeReason: string | null;
  createdAt: string;
}

export interface FraudAlertItem {
  id: number;
  complaintId: number | null;
  clusterId: number | null;
  imageId: number | null;
  userEmail: string;
  alertType: string;
  severity: string;
  similarityScore: number;
  distanceMeters: number;
  explanation: string;
  warningIssued: string;
  status: string;
  createdAt: string;
}

export interface WeatherSnapshot {
  id: number;
  areaName: string;
  wardName: string;
  lat: number;
  lng: number;
  h3Cell: string;
  h3Polygon?: Array<{ lat: number; lng: number }>;
  source: string;
  temperatureC: number;
  humidityPct: number;
  rainfallMm: number;
  precipitationProbPct: number;
  windKmh: number;
  pressureHpa: number;
  weatherCondition: string;
  alertLevel: 'low' | 'moderate' | 'high' | 'critical';
  civicRiskScore: number;
  recommendedDepartment: string;
  preventiveAction: string;
  forecastDaily: Array<{ date: string; tempMax: number; tempMin: number; rainMm: number; rainProb: number }>;
  fetchedAt: string;
}

export interface WeatherSource {
  id: number;
  title: string;
  url: string;
  provider: string;
  dataTypes: string[];
  discoveryMethod: string;
  summary: string;
  discoveredAt: string;
}

export interface AuditLogItem {
  id: number;
  actorEmail: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt: string;
}

export interface NagpurZoneOption {
  id: string;
  name: string;
  ward: string;
  lat: number;
  lng: number;
  drainageRiskBase: number;
  infrastructureNote: string;
  typicalDepartment: string;
}

export interface OverviewData {
  kpis: {
    totalReports: number;
    activeClusters: number;
    resolvedClusters: number;
    awaitingApproval: number;
    escalatedClusters: number;
    openFraudAlerts: number;
    avgResolutionHours: number;
  };
  departments: Array<{
    department: string;
    total: number;
    resolved: number;
    pending: number;
    escalated: number;
  }>;
  categories: Array<{ name: string; count: number }>;
  clusters: IncidentCluster[];
  recentFraudAlerts: FraudAlertItem[];
  pendingReviews: ResolutionReview[];
  weather: WeatherSnapshot[];
  recentAuditLogs: AuditLogItem[];
  zones: NagpurZoneOption[];
}
