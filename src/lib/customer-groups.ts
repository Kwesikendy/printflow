export interface ParsedAccountHierarchy {
  /** Base parent agency name in uppercase trimmed form, e.g. "COLLAGE" */
  parentKey: string
  /** Display parent name, e.g. "COLLAGE" */
  parentDisplay: string
  /** Branch / sub-account label inside parentheses if present, e.g. "KPLC" */
  branchLabel: string | null
  /** True when the customer name is formatted as PARENT(SUB) or PARENT (SUB */
  isSubAccount: boolean
}

/**
 * Parses agency/sub-account naming patterns such as:
 * - "COLLAGE(KPLC)" -> parent: "COLLAGE", branch: "KPLC"
 * - "COLLAGE (GRAND G)" -> parent: "COLLAGE", branch: "GRAND G"
 * - "COLLAGE(FINISHLINE" -> parent: "COLLAGE", branch: "FINISHLINE"
 * - "COLLAGE" -> parent: "COLLAGE", branch: null
 */
export function parseAccountHierarchy(rawName: string): ParsedAccountHierarchy {
  const trimmed = (rawName || '').trim()
  const parenMatch = trimmed.match(/^([^(]+?)\s*\(\s*([^)]*?)\s*\)?$/)
  if (parenMatch) {
    const parent = parenMatch[1].trim()
    const branch = parenMatch[2].trim()
    if (parent.length >= 2 && branch.length >= 1) {
      return {
        parentKey: parent.toLowerCase(),
        parentDisplay: parent.toUpperCase(),
        branchLabel: branch,
        isSubAccount: true,
      }
    }
  }
  return {
    parentKey: trimmed.toLowerCase(),
    parentDisplay: trimmed,
    branchLabel: null,
    isSubAccount: false,
  }
}

export interface DirectoryAccountGroup<T extends { name: string; balance: number; totalInvoiced: number; totalPaid: number; totalJobs: number; hasArrears: boolean; lastTransactionDate: string | null; phone: string | null; email: string | null; source: 'walk_in' | 'marketing'; id: string }> {
  isParentGroup: boolean
  parentKey: string
  displayName: string
  primaryCustomer: T
  /** All accounts in this family (main account + all sub-accounts), sorted by balance due desc */
  members: T[]
  subAccountsCount: number
  owingMembersCount: number
  settledMembersCount: number
  totalJobs: number
  totalInvoiced: number
  totalPaid: number
  balance: number
  hasArrears: boolean
  lastTransactionDate: string | null
}

/**
 * Groups parent accounts with their PARENT(SUB) branches (such as COLLAGE and all COLLAGE(...) sub-accounts)
 * while leaving regular standalone customers as single rows.
 */
export function buildDirectoryGroups<T extends { name: string; balance: number; totalInvoiced: number; totalPaid: number; totalJobs: number; hasArrears: boolean; lastTransactionDate: string | null; phone: string | null; email: string | null; source: 'walk_in' | 'marketing'; id: string }>(
  customers: T[]
): DirectoryAccountGroup<T>[] {
  const byParent = new Map<string, { hasSubBranch: boolean; display: string; members: T[] }>()

  for (const c of customers) {
    const parsed = parseAccountHierarchy(c.name)
    let bucket = byParent.get(parsed.parentKey)
    if (!bucket) {
      bucket = {
        hasSubBranch: parsed.isSubAccount,
        display: parsed.isSubAccount ? parsed.parentDisplay : c.name,
        members: [],
      }
      byParent.set(parsed.parentKey, bucket)
    }
    if (parsed.isSubAccount) {
      bucket.hasSubBranch = true
      bucket.display = parsed.parentDisplay
    }
    bucket.members.push(c)
  }

  const result: DirectoryAccountGroup<T>[] = []

  byParent.forEach((bucket, parentKey) => {
    // Only collapse into a parent group if there is at least 1 sub-account AND 2+ total members
    if (!bucket.hasSubBranch || bucket.members.length < 2) {
      for (const m of bucket.members) {
        result.push({
          isParentGroup: false,
          parentKey: m.name.toLowerCase(),
          displayName: m.name,
          primaryCustomer: m,
          members: [m],
          subAccountsCount: 0,
          owingMembersCount: m.hasArrears ? 1 : 0,
          settledMembersCount: m.hasArrears ? 0 : 1,
          totalJobs: m.totalJobs,
          totalInvoiced: m.totalInvoiced,
          totalPaid: m.totalPaid,
          balance: m.balance,
          hasArrears: m.hasArrears,
          lastTransactionDate: m.lastTransactionDate,
        })
      }
      return
    }

    // Sort members: owing (highest balance first), then main account, then highest invoiced
    const sortedMembers = [...bucket.members].sort((a, b) => {
      if (Math.abs(a.balance - b.balance) > 0.01) return b.balance - a.balance
      const aIsMain = !parseAccountHierarchy(a.name).isSubAccount
      const bIsMain = !parseAccountHierarchy(b.name).isSubAccount
      if (aIsMain !== bIsMain) return aIsMain ? -1 : 1
      return b.totalInvoiced - a.totalInvoiced
    })

    const mainAccount =
      sortedMembers.find((m) => !parseAccountHierarchy(m.name).isSubAccount) || sortedMembers[0]

    const totalJobs = sortedMembers.reduce((s, m) => s + m.totalJobs, 0)
    const totalInvoiced = Math.round(sortedMembers.reduce((s, m) => s + m.totalInvoiced, 0) * 100) / 100
    const totalPaid = Math.round(sortedMembers.reduce((s, m) => s + m.totalPaid, 0) * 100) / 100
    const balance = Math.round(sortedMembers.reduce((s, m) => s + m.balance, 0) * 100) / 100
    const owingMembersCount = sortedMembers.filter((m) => m.hasArrears).length
    const settledMembersCount = sortedMembers.length - owingMembersCount
    const latestDate = sortedMembers.reduce<string | null>((latest, m) => {
      if (!m.lastTransactionDate) return latest
      if (!latest || new Date(m.lastTransactionDate) > new Date(latest)) return m.lastTransactionDate
      return latest
    }, null)

    const subCount = sortedMembers.filter((m) => parseAccountHierarchy(m.name).isSubAccount).length

    result.push({
      isParentGroup: true,
      parentKey,
      displayName: mainAccount && !parseAccountHierarchy(mainAccount.name).isSubAccount
        ? mainAccount.name
        : bucket.display,
      primaryCustomer: mainAccount,
      members: sortedMembers,
      subAccountsCount: subCount,
      owingMembersCount,
      settledMembersCount,
      totalJobs,
      totalInvoiced,
      totalPaid,
      balance,
      hasArrears: balance > 0.05,
      lastTransactionDate: latestDate,
    })
  })

  // Sort: highest combined balance due first, then latest transaction date
  result.sort((a, b) => {
    if (Math.abs(a.balance - b.balance) > 0.01) return b.balance - a.balance
    const aTime = a.lastTransactionDate ? new Date(a.lastTransactionDate).getTime() : 0
    const bTime = b.lastTransactionDate ? new Date(b.lastTransactionDate).getTime() : 0
    return bTime - aTime
  })

  return result
}
