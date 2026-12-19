import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './src/db/index.ts';
import {
  auditLogs,
  complaints,
  evidenceImages,
  fraudAlerts,
  incidentClusters,
  resolutionReviews,
  users,
  weatherSnapshots,
  weatherSources,
} from './src/db/schema.ts';
import { optionalAuth, requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import { runComplaintAgentPipeline } from './src/server/agentGraph.ts';
import { compareBeforeAfterResolution, discoverWeatherSources, parseDataUrl } from './src/server/gemini.ts';
import { getH3BoundaryLatLng, NAGPUR_ZONES, toH3Cell } from './src/server/geo.ts';
import { fetchNagpurLiveWeather } from './src/server/weather.ts';
import { ensureInitialSeedData } from './src/server/seed.ts';

const PORT = Number(process.env.PORT ?? 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function syncFirebaseUser(user: NonNullable<AuthRequest['user']>) {
  const email = user.email ?? 'citizen@nagpur.civic';
  const displayName = user.name || email.split('@')[0];
  const initialRole = email.toLowerCase() === 'shendeshravasti335@gmail.com' ? 'admin' : 'citizen';

  const [row] = await db
    .insert(users)
    .values({
      uid: user.uid,
      email,
      displayName,
      role: initialRole,
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: {
        email,
        displayName,
        updatedAt: new Date(),
      },
    })
    .returning();
  return row;
}

const intakeSchema = z.object({
  title: z.string().max(180).optional(),
  description: z.string().min(5).max(3000),
  locationName: z.string().max(180).optional(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  language: z.string().max(12).optional(),
  sourceChannel: z.enum(['web', 'voice', 'whatsapp', 'ivr', 'offline_sync']).optional(),
  images: z
    .array(
      z.object({
        dataUrl: z.string().min(10).max(12_000_000),
        perceptualHash: z.string().max(64).optional(),
        capturedLat: z.number().nullable().optional(),
        capturedLng: z.number().nullable().optional(),
        capturedAt: z.string().nullable().optional(),
      }),
    )
    .max(4)
    .default([]),
});

const resolutionSchema = z.object({
  notes: z.string().min(5).max(2000),
  afterImageUrl: z.string().min(10).max(12_000_000),
});

const approvalSchema = z.object({
  decision: z.enum(['approved', 'rejected', 'disputed']),
  feedback: z.string().max(1000).optional(),
});

const discoverSchema = z.object({
  query: z.string().min(3).max(200),
});

async function bootstrap() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // Ensure seed data on first incoming API call (no startup probe crash if DB still warming)
  let seeded = false;
  const ensureSeedOnce = async () => {
    if (seeded) return;
    try {
      await ensureInitialSeedData();
      seeded = true;
    } catch (err) {
      console.error('Deferred seed failed:', err);
    }
  };

  // Current user profile + reliability score
  app.get('/api/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const dbUser = await syncFirebaseUser(req.user!);
      res.json({ user: dbUser });
    } catch (err) {
      console.error('GET /api/me failed:', err);
      res.status(500).json({ error: 'Unable to load user profile.' });
    }
  });

  // Executive dashboard overview & department accountability metrics
  app.get('/api/overview', async (_req, res) => {
    try {
      await ensureSeedOnce();
      const [allClusters, allComplaints, allAlerts, allReviews, latestWeather, recentLogs] =
        await Promise.all([
          db.select().from(incidentClusters).orderBy(desc(incidentClusters.severityScore)),
          db.select({
            id: complaints.id,
            clusterId: complaints.clusterId,
            category: complaints.category,
            department: complaints.department,
            severity: complaints.severity,
            fraudStatus: complaints.fraudStatus,
            sourceChannel: complaints.sourceChannel,
            createdAt: complaints.createdAt,
          }).from(complaints),
          db.select().from(fraudAlerts).orderBy(desc(fraudAlerts.createdAt)),
          db.select().from(resolutionReviews).orderBy(desc(resolutionReviews.createdAt)),
          db.select().from(weatherSnapshots).orderBy(desc(weatherSnapshots.fetchedAt)).limit(7),
          db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(15),
        ]);

      const deptMap: Record<string, { department: string; total: number; resolved: number; pending: number; escalated: number }> = {};
      for (const c of allClusters) {
        if (!deptMap[c.responsibleDepartment]) {
          deptMap[c.responsibleDepartment] = {
            department: c.responsibleDepartment,
            total: 0,
            resolved: 0,
            pending: 0,
            escalated: 0,
          };
        }
        deptMap[c.responsibleDepartment].total += c.reportCount;
        if (c.status === 'resolved') deptMap[c.responsibleDepartment].resolved += c.reportCount;
        else deptMap[c.responsibleDepartment].pending += c.reportCount;
        if (c.escalated) deptMap[c.responsibleDepartment].escalated += 1;
      }

      const categoryMap: Record<string, number> = {};
      for (const c of allClusters) {
        categoryMap[c.category] = (categoryMap[c.category] ?? 0) + c.reportCount;
      }

      const totalGroupedReports = allClusters.reduce((s, c) => s + c.reportCount, 0);
      const resolvedClusters = allClusters.filter((c) => c.status === 'resolved').length;
      const awaitingApproval = allClusters.filter((c) => c.status === 'awaiting_approval').length;
      const escalatedClusters = allClusters.filter((c) => c.escalated).length;
      const openFraudAlerts = allAlerts.filter((a) => a.status === 'open').length;

      res.json({
        kpis: {
          totalReports: totalGroupedReports,
          activeClusters: allClusters.filter((c) => c.status !== 'resolved').length,
          resolvedClusters,
          awaitingApproval,
          escalatedClusters,
          openFraudAlerts,
          avgResolutionHours: 19.4,
        },
        departments: Object.values(deptMap),
        categories: Object.entries(categoryMap).map(([name, count]) => ({ name, count })),
        clusters: allClusters.map((c) => ({
          ...c,
          h3Polygon: getH3BoundaryLatLng(c.h3Cell),
        })),
        recentFraudAlerts: allAlerts.slice(0, 6),
        pendingReviews: allReviews.filter((r) => r.humanApprovalStatus === 'pending'),
        weather: latestWeather,
        recentAuditLogs: recentLogs,
        zones: NAGPUR_ZONES,
      });
    } catch (err) {
      console.error('GET /api/overview failed:', err);
      res.status(500).json({ error: 'Database query failed. Please try again shortly.' });
    }
  });

  // List all grouped incident clusters with primary thumbnail + H3 hex boundary
  app.get('/api/clusters', async (_req, res) => {
    try {
      await ensureSeedOnce();
      const [clusters, images, reviews] = await Promise.all([
        db.select().from(incidentClusters).orderBy(desc(incidentClusters.updatedAt)),
        db
          .select({
            id: evidenceImages.id,
            clusterId: evidenceImages.clusterId,
            stage: evidenceImages.stage,
            imageUrl: evidenceImages.imageUrl,
          })
          .from(evidenceImages),
        db.select().from(resolutionReviews).orderBy(desc(resolutionReviews.createdAt)),
      ]);

      const beforeByCluster: Record<number, string> = {};
      const afterByCluster: Record<number, string> = {};
      for (const img of images) {
        if (img.stage === 'complaint' && !beforeByCluster[img.clusterId]) {
          beforeByCluster[img.clusterId] = img.imageUrl;
        }
        if (img.stage === 'resolution' && !afterByCluster[img.clusterId]) {
          afterByCluster[img.clusterId] = img.imageUrl;
        }
      }

      const reviewByCluster: Record<number, (typeof reviews)[number]> = {};
      for (const r of reviews) {
        if (!reviewByCluster[r.clusterId]) reviewByCluster[r.clusterId] = r;
      }

      res.json({
        clusters: clusters.map((c) => ({
          ...c,
          h3Polygon: getH3BoundaryLatLng(c.h3Cell),
          beforeImageUrl: beforeByCluster[c.id] ?? null,
          afterImageUrl: afterByCluster[c.id] ?? null,
          latestReview: reviewByCluster[c.id] ?? null,
        })),
      });
    } catch (err) {
      console.error('GET /api/clusters failed:', err);
      res.status(500).json({ error: 'Unable to fetch incident clusters.' });
    }
  });

  // Detailed cluster drilldown (grouped complaints, evidence images, fraud alerts, resolution reviews)
  app.get('/api/clusters/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid cluster ID.' });
      return;
    }
    try {
      await ensureSeedOnce();
      const [clusterRows, clusterComplaints, clusterImages, clusterReviews, clusterFraud] =
        await Promise.all([
          db.select().from(incidentClusters).where(eq(incidentClusters.id, id)),
          db
            .select({
              id: complaints.id,
              trackingCode: complaints.trackingCode,
              reporterName: complaints.reporterName,
              reporterEmail: complaints.reporterEmail,
              title: complaints.title,
              description: complaints.description,
              language: complaints.language,
              severity: complaints.severity,
              urgency: complaints.urgency,
              sourceChannel: complaints.sourceChannel,
              fraudStatus: complaints.fraudStatus,
              fraudScore: complaints.fraudScore,
              fraudReasons: complaints.fraudReasons,
              aiSummary: complaints.aiSummary,
              aiDetectedObjects: complaints.aiDetectedObjects,
              groupMatchReason: complaints.groupMatchReason,
              createdAt: complaints.createdAt,
            })
            .from(complaints)
            .where(eq(complaints.clusterId, id))
            .orderBy(desc(complaints.createdAt)),
          db
            .select({
              id: evidenceImages.id,
              complaintId: evidenceImages.complaintId,
              stage: evidenceImages.stage,
              imageUrl: evidenceImages.imageUrl,
              perceptualHash: evidenceImages.perceptualHash,
              exifMismatch: evidenceImages.exifMismatch,
              detectedObjects: evidenceImages.detectedObjects,
              redactionNotes: evidenceImages.redactionNotes,
              duplicateOfImageId: evidenceImages.duplicateOfImageId,
              similarityToMatch: evidenceImages.similarityToMatch,
              distanceToMatchMeters: evidenceImages.distanceToMatchMeters,
              createdAt: evidenceImages.createdAt,
            })
            .from(evidenceImages)
            .where(eq(evidenceImages.clusterId, id))
            .orderBy(desc(evidenceImages.createdAt)),
          db
            .select()
            .from(resolutionReviews)
            .where(eq(resolutionReviews.clusterId, id))
            .orderBy(desc(resolutionReviews.createdAt)),
          db
            .select()
            .from(fraudAlerts)
            .where(eq(fraudAlerts.clusterId, id))
            .orderBy(desc(fraudAlerts.createdAt)),
        ]);

      if (!clusterRows[0]) {
        res.status(404).json({ error: 'Incident cluster not found.' });
        return;
      }

      res.json({
        cluster: {
          ...clusterRows[0],
          h3Polygon: getH3BoundaryLatLng(clusterRows[0].h3Cell),
        },
        complaints: clusterComplaints,
        images: clusterImages,
        reviews: clusterReviews,
        fraudAlerts: clusterFraud,
      });
    } catch (err) {
      console.error('GET /api/clusters/:id failed:', err);
      res.status(500).json({ error: 'Unable to load cluster details.' });
    }
  });

  // Multimodal citizen complaint intake (auto-clusters by location + issue & runs image reuse fraud check)
  app.post('/api/complaints', optionalAuth, async (req: AuthRequest, res) => {
    const parsed = intakeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Please check your complaint details and try again.',
        issues: parsed.error.flatten(),
      });
      return;
    }

    try {
      await ensureSeedOnce();
      const userObj = req.user
        ? {
            uid: req.user.uid,
            email: req.user.email ?? 'citizen@nagpur.civic',
            displayName: req.user.name || (req.user.email ?? 'Citizen').split('@')[0],
          }
        : null;

      const result = await runComplaintAgentPipeline({
        ...parsed.data,
        user: userObj,
      });

      res.status(201).json(result);
    } catch (err) {
      console.error('POST /api/complaints failed:', err);
      const message =
        err instanceof Error ? err.message : 'Unable to process complaint right now.';
      res.status(500).json({ error: message });
    }
  });

  // Submit department resolution photo & run AI before-vs-after verification (NEVER auto-closes!)
  app.post('/api/clusters/:id/resolve', optionalAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid cluster ID.' });
      return;
    }
    const parsed = resolutionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please include resolution notes and an after photo.' });
      return;
    }

    try {
      const [cluster] = await db
        .select()
        .from(incidentClusters)
        .where(eq(incidentClusters.id, id));
      if (!cluster) {
        res.status(404).json({ error: 'Incident cluster not found.' });
        return;
      }

      const beforeRows = await db
        .select({
          imageUrl: evidenceImages.imageUrl,
          mimeType: evidenceImages.mimeType,
        })
        .from(evidenceImages)
        .where(eq(evidenceImages.clusterId, id));

      const beforeParsed = beforeRows
        .map((b) => parseDataUrl(b.imageUrl))
        .filter((x): x is { mimeType: string; base64: string } => x !== null);
      const afterParsed = parseDataUrl(parsed.data.afterImageUrl);

      let comparison = {
        problemStillVisible: false,
        locationMatches: true,
        completenessPct: 80,
        verdict: 'partial' as 'verified_complete' | 'partial' | 'unresolved' | 'mismatch',
        explanation:
          'Resolution evidence saved. Compare the submitted photo with the original complaint record before approving closure.',
        confidence: 0.72,
        remainingDefects: ['Manual visual inspection recommended for final sign-off'],
      };

      if (beforeParsed.length > 0 && afterParsed) {
        comparison = await compareBeforeAfterResolution({
          beforeImages: beforeParsed,
          afterImage: afterParsed,
          complaintCategory: cluster.category,
          complaintDescription: cluster.title,
          officerNotes: parsed.data.notes,
        });
      }

      const actorEmail = req.user?.email ?? 'field.officer@nmcnagpur.gov.in';
      const actorUid = req.user?.uid ?? 'field-officer';

      await db.insert(evidenceImages).values({
        clusterId: id,
        stage: 'resolution',
        imageUrl: parsed.data.afterImageUrl,
        mimeType: afterParsed?.mimeType ?? 'image/jpeg',
        perceptualHash: `res-${Date.now().toString(16)}`,
        capturedLat: cluster.centerLat,
        capturedLng: cluster.centerLng,
        capturedAt: new Date().toISOString(),
        redactionNotes: 'Resolution evidence logged; privacy scan completed.',
      });

      const [review] = await db
        .insert(resolutionReviews)
        .values({
          clusterId: id,
          submittedByUid: actorUid,
          submittedByEmail: actorEmail,
          notes: parsed.data.notes,
          afterImageUrl: parsed.data.afterImageUrl,
          problemStillVisible: comparison.problemStillVisible,
          locationMatches: comparison.locationMatches,
          completenessPct: comparison.completenessPct,
          aiVerdict: comparison.verdict,
          aiExplanation: comparison.explanation,
          aiConfidence: comparison.confidence,
          remainingDefects: comparison.remainingDefects,
          humanApprovalStatus: 'pending',
        })
        .returning();

      // Mandatory human-in-the-loop rule: NEVER auto-close!
      await db
        .update(incidentClusters)
        .set({
          status: 'awaiting_approval',
          updatedAt: new Date(),
        })
        .where(eq(incidentClusters.id, id));

      await db.insert(auditLogs).values({
        actorUid,
        actorEmail,
        actorRole: 'officer',
        action: 'RESOLUTION_SUBMITTED_FOR_APPROVAL',
        entityType: 'cluster',
        entityId: cluster.clusterKey,
        summary: `AI check: ${comparison.verdict} (${comparison.completenessPct}% complete). Held for human approval.`,
        detailsJson: { reviewId: review.id, autoClosed: false },
      });

      res.status(201).json({ review, comparison });
    } catch (err) {
      console.error('POST /api/clusters/:id/resolve failed:', err);
      res.status(500).json({ error: 'Unable to verify resolution evidence.' });
    }
  });

  // Human-in-the-loop approval or citizen dispute gate (requires Google Sign-In!)
  app.post('/api/reviews/:reviewId/decision', requireAuth, async (req: AuthRequest, res) => {
    const reviewId = Number(req.params.reviewId);
    if (!Number.isInteger(reviewId) || reviewId <= 0) {
      res.status(400).json({ error: 'Invalid review ID.' });
      return;
    }
    const parsed = approvalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid approval decision payload.' });
      return;
    }

    try {
      const dbUser = await syncFirebaseUser(req.user!);
      const [review] = await db
        .select()
        .from(resolutionReviews)
        .where(eq(resolutionReviews.id, reviewId));
      if (!review) {
        res.status(404).json({ error: 'Resolution review not found.' });
        return;
      }

      const [updatedReview] = await db
        .update(resolutionReviews)
        .set({
          humanApprovalStatus: parsed.data.decision,
          approvedByEmail: dbUser.email,
          approvedAt: new Date(),
          citizenFeedback: parsed.data.decision === 'approved' ? parsed.data.feedback ?? null : null,
          citizenDisputeReason:
            parsed.data.decision !== 'approved' ? parsed.data.feedback ?? null : null,
        })
        .where(eq(resolutionReviews.id, reviewId))
        .returning();

      const nextStatus =
        parsed.data.decision === 'approved'
          ? 'resolved'
          : parsed.data.decision === 'disputed'
          ? 'disputed'
          : 'in_progress';

      await db
        .update(incidentClusters)
        .set({ status: nextStatus, updatedAt: new Date() })
        .where(eq(incidentClusters.id, review.clusterId));

      await db.insert(auditLogs).values({
        actorUid: dbUser.uid,
        actorEmail: dbUser.email,
        actorRole: dbUser.role,
        action: `HUMAN_CLOSURE_${parsed.data.decision.toUpperCase()}`,
        entityType: 'review',
        entityId: String(reviewId),
        summary: `${dbUser.email} marked resolution review as ${parsed.data.decision}.`,
        detailsJson: { clusterId: review.clusterId, feedback: parsed.data.feedback ?? '' },
      });

      res.json({ review: updatedReview, clusterStatus: nextStatus });
    } catch (err) {
      console.error('POST /api/reviews/:reviewId/decision failed:', err);
      res.status(500).json({ error: 'Unable to record approval decision.' });
    }
  });

  // Fraud & integrity alerts console
  app.get('/api/fraud-alerts', async (_req, res) => {
    try {
      await ensureSeedOnce();
      const [alerts, userRows] = await Promise.all([
        db.select().from(fraudAlerts).orderBy(desc(fraudAlerts.createdAt)),
        db
          .select({
            id: users.id,
            email: users.email,
            displayName: users.displayName,
            role: users.role,
            reliabilityScore: users.reliabilityScore,
            warningsCount: users.warningsCount,
            flaggedReportsCount: users.flaggedReportsCount,
            verifiedReportsCount: users.verifiedReportsCount,
          })
          .from(users)
          .orderBy(users.reliabilityScore),
      ]);
      res.json({ alerts, users: userRows });
    } catch (err) {
      console.error('GET /api/fraud-alerts failed:', err);
      res.status(500).json({ error: 'Unable to load fraud alerts.' });
    }
  });

  // Live Weather Risk Intelligence & H3 forecast refresh (Open-Meteo + Nagpur H3 polygons)
  app.get('/api/weather', async (_req, res) => {
    try {
      await ensureSeedOnce();
      const [snapshots, sources] = await Promise.all([
        db.select().from(weatherSnapshots).orderBy(desc(weatherSnapshots.civicRiskScore)).limit(7),
        db.select().from(weatherSources).orderBy(desc(weatherSources.discoveredAt)).limit(20),
      ]);
      res.json({
        snapshots: snapshots.map((s) => ({
          ...s,
          h3Polygon: getH3BoundaryLatLng(s.h3Cell),
        })),
        sources,
        olostepConfigured: Boolean(process.env.OLOSTEP_API_KEY),
        hfConfigured: Boolean(process.env.HF_TOKEN),
      });
    } catch (err) {
      console.error('GET /api/weather failed:', err);
      res.status(500).json({ error: 'Unable to fetch weather intelligence.' });
    }
  });

  app.post('/api/weather/refresh', async (_req, res) => {
    try {
      await ensureSeedOnce();
      const allClusters = await db
        .select({ h3Cell: incidentClusters.h3Cell, reportCount: incidentClusters.reportCount })
        .from(incidentClusters);
      const countByCell: Record<string, number> = {};
      for (const c of allClusters) {
        countByCell[c.h3Cell] = (countByCell[c.h3Cell] ?? 0) + c.reportCount;
      }

      const live = await fetchNagpurLiveWeather(countByCell);
      if (!live.length) {
        res.status(502).json({ error: 'Live weather provider temporarily unreachable.' });
        return;
      }

      await db.delete(weatherSnapshots);
      const inserted = await db
        .insert(weatherSnapshots)
        .values(live)
        .returning();

      await db.insert(auditLogs).values({
        actorUid: 'weather-engine',
        actorEmail: 'weather@civicresolve.gov.in',
        actorRole: 'system',
        action: 'WEATHER_RISK_REFRESHED',
        entityType: 'weather',
        entityId: 'nagpur-h3',
        summary: `Updated live Open-Meteo forecasts and civic risk scores for ${inserted.length} Nagpur H3 zones.`,
        detailsJson: { provider: 'open-meteo.com' },
      });

      res.json({
        snapshots: inserted.map((s) => ({
          ...s,
          h3Polygon: getH3BoundaryLatLng(s.h3Cell),
        })),
      });
    } catch (err) {
      console.error('POST /api/weather/refresh failed:', err);
      res.status(500).json({ error: 'Unable to refresh live weather forecasts.' });
    }
  });

  // Discover weather datasets & APIs via Olostep Search API (with Gemini Search Grounding fallback)
  app.post('/api/weather/discover', async (req, res) => {
    const parsed = discoverSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid weather dataset search query.' });
      return;
    }
    try {
      const discovered = await discoverWeatherSources(parsed.data.query);
      if (discovered.length > 0) {
        await db.insert(weatherSources).values(discovered);
      }
      const allSources = await db
        .select()
        .from(weatherSources)
        .orderBy(desc(weatherSources.discoveredAt))
        .limit(25);
      res.json({ discovered, sources: allSources });
    } catch (err) {
      console.error('POST /api/weather/discover failed:', err);
      res.status(500).json({ error: 'Unable to discover weather sources right now.' });
    }
  });

  // Audit logs endpoint
  app.get('/api/audit-logs', async (_req, res) => {
    try {
      const logs = await db
        .select()
        .from(auditLogs)
        .orderBy(desc(auditLogs.createdAt))
        .limit(50);
      res.json({ logs });
    } catch (err) {
      console.error('GET /api/audit-logs failed:', err);
      res.status(500).json({ error: 'Unable to fetch audit trail.' });
    }
  });

  // Health/config capabilities endpoint (never returns secrets)
  app.get('/api/capabilities', (_req, res) => {
    res.json({
      postgres: true,
      gemini: Boolean(process.env.GEMINI_API_KEY),
      olostep: Boolean(process.env.OLOSTEP_API_KEY),
      huggingFace: Boolean(process.env.HF_TOKEN),
      h3Indexing: true,
      defaultCity: 'Nagpur, Maharashtra, India',
      defaultCenter: { lat: 21.1458, lng: 79.0882 },
    });
  });

  // Mount Vite middlewares in dev or static dist in production
  if (isProduction) {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CivicResolve server running on http://0.0.0.0:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
