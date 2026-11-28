import { createServiceClient } from '@/lib/supabase/server'
import { deleteFromR2 } from '@/lib/r2'

export interface StorageCleanupResult {
  success: boolean
  cutoffIso: string
  olderThanDays: number
  scannedJobs: number
  deletedR2Count: number
  deletedSupabaseCount: number
  clearedJobsCount: number
  error?: string
}

/**
 * Deletes artwork files from Cloudflare R2 (and any legacy Supabase Storage)
 * for completed, picked_up, or cancelled jobs older than `olderThanDays` (default 14).
 */
export async function cleanupOldCompletedArtworks(olderThanDays = 14): Promise<StorageCleanupResult> {
  const days = Math.max(1, Math.floor(olderThanDays))
  const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  const cutoffIso = cutoffDate.toISOString()

  const serviceSupabase = createServiceClient() as any

  const { data: oldJobs, error: fetchErr } = await serviceSupabase
    .from('jobs')
    .select('id, tenant_id, status, artwork_url, updated_at')
    .in('status', ['completed', 'picked_up', 'cancelled'])
    .not('artwork_url', 'is', null)
    .lt('updated_at', cutoffIso)
    .limit(1000)

  if (fetchErr) {
    return {
      success: false,
      cutoffIso,
      olderThanDays: days,
      scannedJobs: 0,
      deletedR2Count: 0,
      deletedSupabaseCount: 0,
      clearedJobsCount: 0,
      error: fetchErr.message,
    }
  }

  const jobs = (oldJobs || []) as Array<{
    id: string
    tenant_id: string
    status: string
    artwork_url: string
    updated_at: string
  }>

  if (jobs.length === 0) {
    return {
      success: true,
      cutoffIso,
      olderThanDays: days,
      scannedJobs: 0,
      deletedR2Count: 0,
      deletedSupabaseCount: 0,
      clearedJobsCount: 0,
    }
  }

  const r2Host = process.env.NEXT_PUBLIC_R2_PUBLIC_URL
    ? new URL(process.env.NEXT_PUBLIC_R2_PUBLIC_URL).host
    : null

  const r2KeysToDelete: string[] = []
  const supabaseKeysToDelete: string[] = []
  const jobIdsToClear: string[] = []

  for (const job of jobs) {
    try {
      const u = new URL(job.artwork_url)
      const sbMatch = u.pathname.match(/\/storage\/v1\/object\/(?:public|authenticated)\/artworks\/(.+)$/)
      if (sbMatch && sbMatch[1]) {
        supabaseKeysToDelete.push(decodeURIComponent(sbMatch[1]))
        jobIdsToClear.push(job.id)
      } else if (r2Host && u.host === r2Host) {
        const r2Key = decodeURIComponent(u.pathname.replace(/^\/+/, ''))
        if (r2Key) r2KeysToDelete.push(r2Key)
        jobIdsToClear.push(job.id)
      }
    } catch {
      // External cloud link (Google Drive / WeTransfer) — do not touch
    }
  }

  let deletedR2Count = 0
  for (let i = 0; i < r2KeysToDelete.length; i += 100) {
    const chunk = r2KeysToDelete.slice(i, i + 100)
    try {
      await deleteFromR2(chunk)
      deletedR2Count += chunk.length
    } catch (r2Err) {
      console.warn('[StorageCleanup] R2 delete chunk warning:', r2Err)
    }
  }

  let deletedSupabaseCount = 0
  for (let i = 0; i < supabaseKeysToDelete.length; i += 100) {
    const chunk = supabaseKeysToDelete.slice(i, i + 100)
    try {
      const { error: sbErr } = await serviceSupabase.storage.from('artworks').remove(chunk)
      if (!sbErr) deletedSupabaseCount += chunk.length
    } catch {
      // Ignore if Supabase Storage is restricted
    }
  }

  let clearedJobsCount = 0
  for (let i = 0; i < jobIdsToClear.length; i += 100) {
    const chunk = jobIdsToClear.slice(i, i + 100)
    const { error: upErr } = await serviceSupabase
      .from('jobs')
      .update({ artwork_url: null })
      .in('id', chunk)
    if (!upErr) clearedJobsCount += chunk.length
  }

  return {
    success: true,
    cutoffIso,
    olderThanDays: days,
    scannedJobs: jobs.length,
    deletedR2Count,
    deletedSupabaseCount,
    clearedJobsCount,
  }
}
