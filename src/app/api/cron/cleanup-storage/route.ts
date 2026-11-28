import { NextRequest, NextResponse } from 'next/server'
import { cleanupOldCompletedArtworks } from '@/lib/storage-cleanup'

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const secret = searchParams.get('secret') || searchParams.get('key')
    const authHeader = req.headers.get('authorization')
    const bearerSecret = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null

    const expectedSecret = process.env.CRON_SECRET || process.env.BACKUP_CRON_SECRET
    if (expectedSecret && secret !== expectedSecret && bearerSecret !== expectedSecret) {
      return NextResponse.json({ error: 'Unauthorized: Invalid CRON_SECRET' }, { status: 401 })
    }

    const daysParam = Number(searchParams.get('days') || '14')
    const olderThanDays = Number.isFinite(daysParam) && daysParam > 0 ? daysParam : 14

    const result = await cleanupOldCompletedArtworks(olderThanDays)
    return NextResponse.json(result, { status: result.success ? 200 : 500 })
  } catch (err: any) {
    console.error('[Cron Storage Cleanup Error]:', err)
    return NextResponse.json(
      { success: false, error: err.message || 'Storage cleanup failed' },
      { status: 500 }
    )
  }
}

export async function POST(req: NextRequest) {
  return GET(req)
}
