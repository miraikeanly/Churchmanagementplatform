import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useAutoRefresh } from '../../hooks/useAutoRefresh';
import { EdgeKV as supabaseAdmin } from '../../../lib/edgeKvClient';
import { trackActivity } from '../../../lib/auditLogger';
import {
  Search, SortAsc, SortDesc, CheckCircle2, Circle, CheckSquare, Square,
  Save, Download, Calendar as CalendarIcon, Users, TrendingDown, TrendingUp,
  ChevronLeft, ChevronRight, BarChart3, ClipboardList, AlertTriangle,
  Loader2, X, Sparkles, Filter, RotateCcw, Phone, MessageCircle, Edit2, RefreshCw,
  Trash2, Edit, Heart, User, MapPin, Mail, Cake, Church, Lock, Unlock,
  ChevronDown, UserCheck, Home, UserPlus, GripVertical, ArrowRightLeft, ZoomIn, ExternalLink,
  Camera, Check, Sun, Moon} from 'lucide-react';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip,
  CartesianGrid, ReferenceLine, Cell
} from 'recharts';
import { Info } from 'lucide-react';
import { getAge, parseLocalDate } from '../../../lib/age';
import { IBADAH_LABEL } from '../../../lib/ibadahOptions';
import FaceAttendanceScannerModal from './FaceAttendanceScannerModal';

const KV = 'kv_store_561004a0';
const SERVICE_TYPE = 'Ibadah Umum';

function toMember(r: { key: string; value: unknown }): Member | null {
  const m = r.value as any;
  if (!m?.name) return null;
  return {
    id: m.id || r.key,
    name: m.name,
    nickname: m.nickname,
    note: m.note,
    photoUrl: m.photoUrl || undefined,
    address: m.address,
    phone: m.phone || (Array.isArray(m.phones) && m.phones.length > 0 ? m.phones[0] : undefined),
    phones: Array.isArray(m.phones) ? m.phones : (m.phone ? [m.phone] : []),
    email: m.email,
    status: m.status,
    pksName: m.pksName,
    komselId: m.komselId,
    joinDate: m.joinDate,
    birthDate: m.birthDate,
    birthPlace: m.birthPlace,
    gender: m.gender,
    maritalStatus: m.maritalStatus,
    marriageDate: m.marriageDate,
    spouseName: m.spouseName,
    children: m.children,
    parentName: m.parentName,
    parentId: m.parentId,
    familyId: m.familyId,
    baptismStatus: m.baptismStatus,
    baptismDate: m.baptismDate,
    pelayan: m.pelayan,
    ibadah: m.ibadah,
    createdAt: m.createdAt,
    _rawKey: r.key,
  };
}

interface Member {
  id: string;
  name: string;
  nickname?: string;
  note?: string;
  photoUrl?: string;
  address?: string;
  phone?: string;
  phones?: string[];
  email?: string;
  status?: string;
  pksName?: string;
  komselId?: string;
  joinDate?: string;
  birthDate?: string;
  birthPlace?: string;
  gender?: string;
  maritalStatus?: string;
  marriageDate?: string;
  spouseName?: string;
  children?: { name: string; birthDate?: string }[];
  parentName?: string;
  parentId?: string;
  familyId?: string;
  baptismStatus?: string;
  baptismDate?: string;
  pelayan?: string[];
  ibadah?: string[];
  createdAt?: string;
  _rawKey?: string;
}

export interface AttendanceFamilyGroup {
  key: string;
  familyName: string;
  parents: Member[];
  children: Member[];
  grandchildren: Member[];
  otherMembers: Member[];
  allMembers: Member[];
}

// Clean and normalize strings for matching (lowercase, letters and numbers only)
function cleanAlphaNumeric(s?: string): string {
  if (!s) return '';
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Generate valid name variants for a person
// e.g. "(Lele) Budi Harmanto" -> ["lelebudiharmanto", "budiharmanto", "lele"]
// e.g. "Helen (istri Bean)" -> ["helenistribean", "helen", "bean"]
function getNameVariants(name?: string): string[] {
  if (!name) return [];
  const raw = name.toLowerCase().trim();
  const withoutParens = raw.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  const parensMatch = raw.match(/\(([^)]+)\)/);
  const insideParens = parensMatch ? parensMatch[1].replace(/istri|suami/gi, '').trim() : '';

  const set = new Set<string>();
  const cRaw = cleanAlphaNumeric(raw);
  const cNoParens = cleanAlphaNumeric(withoutParens);
  const cInside = cleanAlphaNumeric(insideParens);

  if (cRaw.length >= 3) set.add(cRaw);
  if (cNoParens.length >= 3) set.add(cNoParens);
  if (cInside.length >= 3) set.add(cInside);

  return Array.from(set);
}

export function buildAttendanceFamilyGroups(
  allMembers: Member[],
  customLinks?: Array<{ id1: string; id2: string; role?: 'parent' | 'child' | 'grandchild' }>,
  customUnlinks?: Array<{ memberId: string; familyKey: string }>,
  roleOverrides?: Record<string, 'parent' | 'child' | 'grandchild'>,
  customFamilyCardMembers?: string[]
): AttendanceFamilyGroup[] {
  const memberById = new Map<string, Member>();
  for (const m of allMembers) {
    memberById.set(m.id, m);
  }

  // Disjoint-set / Union-Find with union-by-size to group related members into stable family clusters
  const parentMap = new Map<string, string>();
  const sizeMap = new Map<string, number>();
  const find = (id: string): string => {
    if (!parentMap.has(id)) {
      parentMap.set(id, id);
      sizeMap.set(id, 1);
    }
    if (parentMap.get(id) !== id) {
      parentMap.set(id, find(parentMap.get(id)!));
    }
    return parentMap.get(id)!;
  };
  const union = (id1: string, id2: string) => {
    const root1 = find(id1);
    const root2 = find(id2);
    if (root1 !== root2) {
      const size1 = sizeMap.get(root1) || 1;
      const size2 = sizeMap.get(root2) || 1;
      // Preserve existing cluster root: attach smaller/newer root to larger/first root
      if (size1 >= size2) {
        parentMap.set(root2, root1);
        sizeMap.set(root1, size1 + size2);
      } else {
        parentMap.set(root1, root2);
        sizeMap.set(root2, size1 + size2);
      }
    }
  };

  // Build index: normalized variant -> Set of member IDs
  // To avoid ambiguous merges, a variant only matches if it uniquely identifies a person
  const variantToMembers = new Map<string, Set<string>>();
  for (const m of allMembers) {
    const variants = new Set([
      ...getNameVariants(m.name),
      ...(m.nickname ? getNameVariants(m.nickname) : [])
    ]);
    for (const v of variants) {
      if (v.length >= 3) {
        if (!variantToMembers.has(v)) variantToMembers.set(v, new Set());
        variantToMembers.get(v)!.add(m.id);
      }
    }
  }

  // Find member matching a target string query
  const findMemberMatch = (targetStr?: string): string | null => {
    if (!targetStr) return null;
    const queryVariants = getNameVariants(targetStr);
    for (const q of queryVariants) {
      if (q.length >= 3 && variantToMembers.has(q)) {
        const matches = Array.from(variantToMembers.get(q)!);
        if (matches.length === 1) {
          return matches[0];
        }
      }
    }
    // Secondary fallback: check exact name or nickname match (case-insensitive)
    const lowerTrim = targetStr.toLowerCase().trim();
    const exact = allMembers.find(m => 
      m.name.toLowerCase().trim() === lowerTrim ||
      (m.nickname && m.nickname.toLowerCase().trim() === lowerTrim)
    );
    if (exact) return exact.id;

    // Substring match if unique
    if (lowerTrim.length >= 4) {
      const candidates = allMembers.filter(m => 
        m.name.toLowerCase().includes(lowerTrim) ||
        lowerTrim.includes(m.name.toLowerCase()) ||
        (m.nickname && lowerTrim.includes(m.nickname.toLowerCase()))
      );
      if (candidates.length === 1) return candidates[0].id;
    }

    return null;
  };

  // Members explicitly placed/unlinked/carded by admin must NEVER be auto-merged by fuzzy heuristics
  const manuallyControlledIds = new Set<string>(customFamilyCardMembers || []);
  if (Array.isArray(customLinks)) {
    for (const l of customLinks) {
      if (l.id2) manuallyControlledIds.add(l.id2);
    }
  }
  const unlinkedMemberToTargets = new Map<string, Set<string>>();
  if (Array.isArray(customUnlinks)) {
    for (const u of customUnlinks) {
      if (u.memberId && u.familyKey) {
        if (!unlinkedMemberToTargets.has(u.memberId)) {
          unlinkedMemberToTargets.set(u.memberId, new Set());
        }
        unlinkedMemberToTargets.get(u.memberId)!.add(u.familyKey);
      }
    }
  }
  const isBlockedByUnlink = (idA: string, idB: string): boolean => {
    return Boolean(
      unlinkedMemberToTargets.get(idA)?.has(idB) ||
      unlinkedMemberToTargets.get(idB)?.has(idA)
    );
  };
  const safeUnion = (idA: string, idB: string) => {
    if (idA === idB) return;
    if (manuallyControlledIds.has(idA) || manuallyControlledIds.has(idB)) return;
    if (isBlockedByUnlink(idA, idB)) return;
    union(idA, idB);
  };

  // 1. Group by explicit familyId
  const familyIdClusters = new Map<string, string[]>();
  for (const m of allMembers) {
    if (m.familyId && m.familyId.trim()) {
      if (!familyIdClusters.has(m.familyId)) {
        familyIdClusters.set(m.familyId, []);
      }
      familyIdClusters.get(m.familyId)!.push(m.id);
    }
  }
  for (const ids of familyIdClusters.values()) {
    for (let i = 1; i < ids.length; i++) {
      safeUnion(ids[0], ids[i]);
    }
  }

  // 2. Link spouses (e.g. Anton Aprilyanto <-> Christiany, Antoni Hansen <-> Lily, Bean <-> Helen)
  for (const m of allMembers) {
    if (m.spouseName && m.spouseName.trim()) {
      const matchId = findMemberMatch(m.spouseName);
      if (matchId && matchId !== m.id) {
        safeUnion(m.id, matchId);
      }
    }
  }

  // Helper to check if a member is already married (forms their own nuclear household)
  const isMemberMarried = (member: Member): boolean => {
    const status = (member.maritalStatus || '').toLowerCase().trim();
    return Boolean(member.spouseName && member.spouseName.trim()) ||
      status === 'married' || status === 'menikah';
  };

  // 3. Link parent and children:
  // Nuclear family unit rule: an unmarried child stays with their parents' family card.
  // Once a child marries, they form their own separate family card and do not merge into parents' family card!
  for (const m of allMembers) {
    if (!isMemberMarried(m)) {
      if (m.parentId && memberById.has(m.parentId)) {
        safeUnion(m.id, m.parentId);
      } else if (m.parentName && m.parentName.trim()) {
        const matchId = findMemberMatch(m.parentName);
        if (matchId && matchId !== m.id) {
          safeUnion(m.id, matchId);
        }
      }
    }
  }

  // 4. Link by children list from parent:
  // Only sync children that exist in the congregation and are NOT married
  for (const m of allMembers) {
    if (Array.isArray(m.children) && m.children.length > 0) {
      for (const c of m.children) {
        if (c?.name && c.name.trim()) {
          const matchId = findMemberMatch(c.name);
          if (matchId && matchId !== m.id) {
            const childMember = memberById.get(matchId);
            if (childMember && !isMemberMarried(childMember)) {
              safeUnion(m.id, matchId);
            }
          }
        }
      }
    }
  }

  // 5. Smart Address Linking:
  // Members living at the EXACT same home address (>= 15 chars, not email) who share same household
  // Note: custom family card members should NOT be forcefully grouped into someone else's address cluster
  const customCardSet = new Set<string>(customFamilyCardMembers || []);
  const addressToMembers = new Map<string, string[]>();
  for (const m of allMembers) {
    // Skip address linking for members who have an explicit custom family card or manual placement
    if (customCardSet.has(m.id) || manuallyControlledIds.has(m.id)) continue;
    const rawAddr = (m.address || '').trim().toLowerCase();
    // Exclude emails or very short vague addresses
    if (rawAddr.length >= 15 && !rawAddr.includes('@')) {
      const normAddr = cleanAlphaNumeric(rawAddr);
      if (normAddr.length >= 12) {
        if (!addressToMembers.has(normAddr)) {
          addressToMembers.set(normAddr, []);
        }
        addressToMembers.get(normAddr)!.push(m.id);
      }
    }
  }
  for (const ids of addressToMembers.values()) {
    // Only link if at most 5 people (prevents false matches on apartment / common boarding houses)
    if (ids.length >= 2 && ids.length <= 5) {
      for (let i = 1; i < ids.length; i++) {
        safeUnion(ids[0], ids[i]);
      }
    }
  }

  // Group members by root ID from standard union-find
  const rawClusters = new Map<string, Member[]>();
  for (const m of allMembers) {
    const root = find(m.id);
    if (!rawClusters.has(root)) {
      rawClusters.set(root, []);
    }
    rawClusters.get(root)!.push(m);
  }

  // Build unlinks set: "familyRoot:memberId"
  const unlinkPairs = new Set<string>();
  if (Array.isArray(customUnlinks)) {
    for (const u of customUnlinks) {
      if (u.memberId && u.familyKey) {
        unlinkPairs.add(`${u.familyKey}:${u.memberId}`);
      }
    }
  }

  // Filter out unlinked members from raw clusters (check rootId AND any member in cluster so root shifts never cause unlinked members to wander back)
  const clusters = new Map<string, Member[]>();
  for (const [rootId, groupMembers] of rawClusters.entries()) {
    const kept = groupMembers.filter(m => {
      if (unlinkPairs.has(`${rootId}:${m.id}`)) return false;
      const blockedAgainst = unlinkedMemberToTargets.get(m.id);
      if (blockedAgainst && groupMembers.some(other => other.id !== m.id && blockedAgainst.has(other.id))) {
        return false;
      }
      return true;
    });
    if (kept.length > 0) {
      clusters.set(rootId, kept);
    }
  }

  // Ensure members who explicitly have a custom family card have their own dedicated cluster root
  for (const cardMemberId of customCardSet) {
    const target = memberById.get(cardMemberId);
    if (!target) continue;

    // If target is in another cluster where they are not the root or key, detach them so they have their own card
    for (const [cKey, cMembers] of Array.from(clusters.entries())) {
      if (cKey !== cardMemberId && cMembers.some(m => m.id === cardMemberId)) {
        const remaining = cMembers.filter(m => m.id !== cardMemberId);
        if (remaining.length > 0) {
          clusters.set(cKey, remaining);
        } else {
          clusters.delete(cKey);
        }
      }
    }

    if (!clusters.has(cardMemberId)) {
      clusters.set(cardMemberId, [target]);
    } else {
      const existing = clusters.get(cardMemberId)!;
      if (!existing.some(m => m.id === cardMemberId)) {
        existing.unshift(target);
      }
    }

    // Auto-sync spouse if target has spouseName
    if (target.spouseName && target.spouseName.trim()) {
      const spouseId = findMemberMatch(target.spouseName);
      if (spouseId && spouseId !== target.id) {
        const spouseMember = memberById.get(spouseId);
        if (spouseMember && !unlinkPairs.has(`${cardMemberId}:${spouseId}`)) {
          // Remove spouse from any other cluster
          for (const [cKey, cMembers] of Array.from(clusters.entries())) {
            if (cKey !== cardMemberId && cMembers.some(m => m.id === spouseId)) {
              const remaining = cMembers.filter(m => m.id !== spouseId);
              if (remaining.length > 0) clusters.set(cKey, remaining);
              else clusters.delete(cKey);
            }
          }
          const currentGroup = clusters.get(cardMemberId)!;
          if (!currentGroup.some(m => m.id === spouseId)) {
            currentGroup.push(spouseMember);
          }
        }
      }
    }

    // Auto-sync children if target has children
    if (Array.isArray(target.children) && target.children.length > 0) {
      for (const c of target.children) {
        if (c?.name && c.name.trim()) {
          const childId = findMemberMatch(c.name);
          if (childId && childId !== target.id) {
            const childMember = memberById.get(childId);
            if (childMember && !isMemberMarried(childMember) && !unlinkPairs.has(`${cardMemberId}:${childId}`)) {
              // Remove child from any other cluster
              for (const [cKey, cMembers] of Array.from(clusters.entries())) {
                if (cKey !== cardMemberId && cMembers.some(m => m.id === childId)) {
                  const remaining = cMembers.filter(m => m.id !== childId);
                  if (remaining.length > 0) clusters.set(cKey, remaining);
                  else clusters.delete(cKey);
                }
              }
              const currentGroup = clusters.get(cardMemberId)!;
              if (!currentGroup.some(m => m.id === childId)) {
                currentGroup.push(childMember);
              }
            }
          }
        }
      }
    }
  }

  // 6. Apply custom/manual family links (from "+ Tambah Anggota" modal)
  // Direct placement: find where link.id1 is located, and guarantee link.id2 is moved into that exact cluster!
  if (Array.isArray(customLinks)) {
    for (const link of customLinks) {
      if (link.id1 && link.id2 && memberById.has(link.id1) && memberById.has(link.id2)) {
        const targetMember = memberById.get(link.id2)!;
        // Find cluster containing link.id1
        let hostClusterKey: string | null = null;
        for (const [cKey, cMembers] of clusters.entries()) {
          if (cKey === link.id1 || cMembers.some(m => m.id === link.id1)) {
            hostClusterKey = cKey;
            break;
          }
        }

        if (hostClusterKey) {
          // Remove targetMember from any other cluster
          for (const [cKey, cMembers] of Array.from(clusters.entries())) {
            if (cKey !== hostClusterKey && cMembers.some(m => m.id === targetMember.id)) {
              const remaining = cMembers.filter(m => m.id !== targetMember.id);
              if (remaining.length > 0) clusters.set(cKey, remaining);
              else clusters.delete(cKey);
            }
          }
          const hostGroup = clusters.get(hostClusterKey)!;
          if (!hostGroup.some(m => m.id === targetMember.id)) {
            hostGroup.push(targetMember);
          }
        }
      }
    }
  }

  const result: AttendanceFamilyGroup[] = [];

  for (const [rootId, groupMembers] of clusters.entries()) {
    // Include group if:
    // 1. It has 2 or more linked members in congregation
    // 2. OR any member explicitly created a custom family card
    // 3. OR member is married / has children data recorded in their profile
    const hasExplicitCard = groupMembers.some(m => customCardSet.has(m.id));
    const hasRecordedFamily = groupMembers.some(m => 
      (Array.isArray(m.children) && m.children.length > 0) || Boolean(m.spouseName && m.spouseName.trim())
    );

    if (groupMembers.length < 2 && !hasExplicitCard && !hasRecordedFamily) {
      continue;
    }

    // Separate into parents, children, grandchildren, others
    const parents: Member[] = [];
    const children: Member[] = [];
    const grandchildren: Member[] = [];
    const others: Member[] = [];

    for (const m of groupMembers) {
      // Check explicit role override first (e.g. from "+ Tambah Anggota" modal or drag-and-drop)
      // Check multiple key patterns: rootId:memberId, any memberInGroup:memberId, or direct memberId
      let explicitRole: 'parent' | 'child' | 'grandchild' | undefined = undefined;
      if (roleOverrides) {
        if (roleOverrides[`${rootId}:${m.id}`]) {
          explicitRole = roleOverrides[`${rootId}:${m.id}`];
        } else {
          // Check if any other member in this group was used as the family key when assigning role
          for (const other of groupMembers) {
            if (roleOverrides[`${other.id}:${m.id}`]) {
              explicitRole = roleOverrides[`${other.id}:${m.id}`];
              break;
            }
          }
          if (!explicitRole && roleOverrides[m.id]) {
            explicitRole = roleOverrides[m.id];
          }
        }
      }

      if (explicitRole === 'grandchild') {
        grandchildren.push(m);
        continue;
      }
      if (explicitRole === 'child') {
        children.push(m);
        continue;
      }
      if (explicitRole === 'parent') {
        parents.push(m);
        continue;
      }

      // Natural deduction:
      const isParentByChildren = (Array.isArray(m.children) && m.children.length > 0) ||
        groupMembers.some(other => other.parentId === m.id || (other.parentName && findMemberMatch(other.parentName) === m.id));

      const isParentByMarriage = isMemberMarried(m);

      const isChildByParent = (m.parentId && groupMembers.some(p => p.id === m.parentId)) ||
        groupMembers.some(p => (p.parentName && findMemberMatch(m.parentName) === p.id) || (Array.isArray(p.children) && p.children.some(c => findMemberMatch(c?.name) === m.id)));

      if (isChildByParent && !isParentByChildren) {
        children.push(m);
      } else if (isParentByChildren || isParentByMarriage) {
        parents.push(m);
      } else {
        // If there's an explicit custom card created for this family, default extra members to child rather than hiding in otherMembers
        if (hasExplicitCard && groupMembers.length > 1) {
          children.push(m);
        } else {
          others.push(m);
        }
      }
    }

    // If parents is empty (e.g. single parent or custom card), fallback to head member
    if (parents.length === 0 && groupMembers.length > 0) {
      // Prefer someone with an explicit card or first member
      const cardMember = groupMembers.find(m => customCardSet.has(m.id));
      parents.push(cardMember || groupMembers[0]);
    }

    // Determine family head / family name
    // If a member has an explicit custom family card, prioritize them as head!
    let head = groupMembers.find(m => customCardSet.has(m.id));
    if (!head) {
      head = parents.find(p => p.gender === 'male' || p.gender === 'L');
    }
    if (!head) head = parents[0] || groupMembers[0];

    const familyName = `Keluarga ${head.name}`;

    result.push({
      key: rootId,
      familyName,
      parents,
      children,
      grandchildren,
      otherMembers: others,
      allMembers: groupMembers,
    });
  }

  // Sort groups alphabetically by familyName
  result.sort((a, b) => a.familyName.localeCompare(b.familyName, 'id'));
  return result;
}

export type WorshipSessionSlot = 'pagi' | 'sore';

interface Session {
  id: string;
  date: string;
  serviceType: string;
  sessionSlot?: WorshipSessionSlot;
  sessionLabel?: string;
  presentIds: string[];
  savedAt: string;
}

function getSessionSlot(s: Pick<Session, 'id' | 'sessionSlot'>): WorshipSessionSlot | 'legacy' {
  if (s.sessionSlot === 'pagi' || String(s.id || '').endsWith('_Pagi')) return 'pagi';
  if (s.sessionSlot === 'sore' || String(s.id || '').endsWith('_Sore')) return 'sore';
  return 'legacy';
}

function getDefaultSessionId(date: string, slot: WorshipSessionSlot): string {
  return slot === 'pagi' ? `sess_${date}_Ibadah_Umum_Pagi` : `sess_${date}_Ibadah_Umum_Sore`;
}

function getSessionDisplayLabel(slot: WorshipSessionSlot | 'legacy'): string {
  if (slot === 'pagi') return 'Sesi Pagi';
  if (slot === 'sore') return 'Sesi Sore';
  return 'Ibadah Umum';
}

function findSessionForDateAndSlot(
  sessions: Session[],
  date: string,
  slot: WorshipSessionSlot
): Session | undefined {
  const exact = sessions.find(s => s.date === date && getSessionSlot(s) === slot);
  if (exact) return exact;
  // Backward compatibility: legacy single-session records (before Pagi/Sore split) map to Pagi by default
  if (slot === 'pagi') {
    return sessions.find(s => s.date === date && getSessionSlot(s) === 'legacy');
  }
  return undefined;
}

export const STATUS_STYLE: Record<string, string> = {
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  new: 'bg-blue-50 text-blue-700 border-blue-200',
  inactive: 'bg-gray-100 text-gray-500 border-gray-200',
  visitor: 'bg-amber-50 text-amber-800 border-amber-200',
  visitors: 'bg-amber-50 text-amber-800 border-amber-200',
};

export const STATUS_LABEL: Record<string, string> = {
  active: 'Aktif',
  new: 'Jemaat Baru',
  inactive: 'Tidak Aktif',
  visitor: 'Visitors',
  visitors: 'Visitors',
};

// ─── Helpers ────────────────────────────────────────────────────────────────
const pad2 = (n: number) => String(n).padStart(2, '0');
const fmt = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const monthLabel = (y: number, m: number) =>
  new Date(y, m - 1).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });

function formatDateLabel(dateStr: string) {
  if (!dateStr) return 'Pilih Tanggal';
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  const dayName = d.toLocaleDateString('id-ID', { weekday: 'short' });
  return `${dayName}, ${parts[2]}/${parts[1]}/${parts[0]}`;
}


// Get all Sundays in a given year-month
function sundaysInMonth(year: number, month: number): string[] {
  const dates: string[] = [];
  const d = new Date(year, month - 1, 1);
  while (d.getMonth() === month - 1) {
    if (d.getDay() === 0) dates.push(fmt(new Date(d)));
    d.setDate(d.getDate() + 1);
  }
  return dates;
}

// Returns true ONLY for active members explicitly linked to Ibadah Raya / Ibadah Umum ('IR')
function isIbadahRayaMember(m: Member): boolean {
  const statusLower = (m.status || 'active').toLowerCase().trim();
  if (
    statusLower === 'inactive' ||
    statusLower === 'tidak aktif' ||
    statusLower === 'non-aktif' ||
    statusLower === 'nonaktif' ||
    statusLower === 'visitor' ||
    statusLower === 'visitors' ||
    statusLower === 'tamu'
  ) {
    return false;
  }
  const ibadah = m.ibadah || [];
  return ibadah.includes('IR');
}

// Inactive rule: only inactive if absent in 3 consecutive distinct weeks of general service sessions
// Must have at least 3 distinct weeks recorded in history; excludes visitors and members joined within 3 weeks.
function getInactiveMembers(members: Member[], sessions: Session[], currentPresent?: Set<string>): string[] {
  const generalSessions = sessions
    .filter(s => s.serviceType === SERVICE_TYPE)
    .sort((a, b) => b.date.localeCompare(a.date));

  // Group sessions by distinct Sunday/week key
  const distinctWeeksMap = new Map<string, Session[]>();
  for (const s of generalSessions) {
    const wInfo = getWeekInfo(s.date);
    const weekKey = wInfo.sundayDate;
    if (!distinctWeeksMap.has(weekKey)) {
      distinctWeeksMap.set(weekKey, []);
    }
    distinctWeeksMap.get(weekKey)!.push(s);
  }

  const distinctWeekKeys = Array.from(distinctWeeksMap.keys()).sort().reverse();

  // If there are less than 3 distinct weeks recorded in history, no one can be declared "jarang aktif"
  if (distinctWeekKeys.length < 3) return [];

  const last3WeekKeys = distinctWeekKeys.slice(0, 3);
  const oldestOf3Weeks = last3WeekKeys[last3WeekKeys.length - 1]; // earliest Sunday date among the 3

  return members
    .filter(m => {
      // Only check active IR members
      if (!isIbadahRayaMember(m)) return false;

      // Exclude members who joined recently (less than 3 weeks ago)
      const joinStr = (m.joinDate || m.createdAt || '').slice(0, 10);
      if (joinStr && joinStr > oldestOf3Weeks) {
        return false;
      }

      // If currently checked as present in this session, exclude from inactive list
      if (currentPresent?.has(m.id)) return false;

      // Inactive if NOT present in any session across the last 3 distinct weeks
      let attendedInLast3Weeks = false;
      for (const wKey of last3WeekKeys) {
        const weekSessions = distinctWeeksMap.get(wKey) || [];
        const attendedThisWeek = weekSessions.some(s => s.presentIds && s.presentIds.includes(m.id));
        if (attendedThisWeek) {
          attendedInLast3Weeks = true;
          break;
        }
      }

      return !attendedInLast3Weeks;
    })
    .map(m => m.id);
}

// Week calculations (Monday - Sunday)
function getWeekInfo(dateStr: string) {
  const parts = dateStr.split('-').map(Number);
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  const day = d.getDay(); // 0 is Sunday, 1 is Monday
  const diffToMonday = day === 0 ? -6 : 1 - day;
  
  const monday = new Date(d);
  monday.setDate(d.getDate() + diffToMonday);

  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    const cur = new Date(monday);
    cur.setDate(monday.getDate() + i);
    dates.push(fmt(cur));
  }

  return {
    monday: fmt(monday),
    sunday: fmt(sunday),
    dates,
    sundayDate: fmt(sunday),
    label: `${monday.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })} - ${sunday.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}`,
    shortLabel: `${monday.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })} - ${sunday.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })}`,
  };
}

// ─── Sub-components ──────────────────────────────────────────────────────────
function Avatar({ name, photoUrl, present }: { name: string; photoUrl?: string; present: boolean }) {
  const [imgError, setImgError] = useState(false);
  const initials = name.split(' ').slice(0, 2).map(w => w[0]).join('').toUpperCase();

  if (photoUrl && !imgError) {
    return (
      <div className="relative flex-shrink-0">
        <img
          src={photoUrl}
          alt={name}
          onError={() => setImgError(true)}
          className={`w-11 h-11 rounded-full object-cover border-2 transition-all ${
            present ? 'border-emerald-500 shadow-xs' : 'border-gray-200'
          }`}
        />
        {present && (
          <span className="absolute bottom-0 right-0 w-3.5 h-3.5 bg-emerald-500 border-2 border-white rounded-full" />
        )}
      </div>
    );
  }

  return (
    <div className={`w-11 h-11 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0 transition-colors ${present ? 'bg-emerald-500 text-white' : 'bg-gray-200 text-gray-500'}`}>
      {initials}
    </div>
  );
}

// ─── Modal Info Ringkas Jemaat ────────────────────────────────────────────────
function MemberQuickInfoModal({
  member,
  onClose,
}: {
  member: Member | null;
  onClose: () => void;
}) {
  if (!member) return null;

  // Format Birth Date and Age if present
  let birthDateFormatted = '–';
  let age = -1;
  if (member.birthDate) {
    try {
      age = getAge(member.birthDate);
      const d = parseLocalDate(member.birthDate);
      if (d && !isNaN(d.getTime())) {
        birthDateFormatted = new Intl.DateTimeFormat('id-ID', {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        }).format(d);
      } else {
        birthDateFormatted = member.birthDate;
      }
    } catch {
      birthDateFormatted = member.birthDate;
    }
  }

  // Marital / Spouse info
  const maritalStatusLabel: Record<string, string> = {
    single: 'Single / Belum Menikah',
    married: 'Menikah',
    divorced: 'Cerai',
    widowed: 'Duda / Janda',
  };

  const spouseLabel = member.gender === 'female' ? 'Nama Suami' : 'Nama Istri';

  // Primary and secondary phones
  const phoneList = (member.phones && member.phones.length > 0)
    ? member.phones
    : member.phone ? [member.phone] : [];
  const primaryPhone = phoneList[0];

  const [showPhotoPreview, setShowPhotoPreview] = useState(false);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-gray-100 flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Banner */}
        <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 px-5 py-4 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center text-blue-300">
              <Info size={17} />
            </div>
            <div>
              <h3 className="font-bold text-sm sm:text-base text-white leading-tight">Detail Jemaat</h3>
              <p className="text-[11px] text-blue-200/80">Tersinkronisasi otomatis dengan Data Jemaat & Komsel</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-white/70 hover:text-white hover:bg-white/10 rounded-xl transition-colors cursor-pointer"
            title="Tutup"
          >
            <X size={18} />
          </button>
        </div>

        {/* Member Profile Banner */}
        <div className="p-4 sm:p-5 border-b border-gray-100 flex items-center gap-3.5 bg-gray-50/70 shrink-0">
          <div
            onClick={() => {
              if (member.photoUrl) setShowPhotoPreview(true);
            }}
            className={`relative group shrink-0 ${member.photoUrl ? 'cursor-pointer' : ''}`}
            title={member.photoUrl ? 'Klik untuk memperbesar foto profil' : undefined}
          >
            <Avatar name={member.name} photoUrl={member.photoUrl} present={false} />
            {member.photoUrl && (
              <div className="absolute inset-0 bg-black/35 rounded-full opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition-opacity backdrop-blur-[1px]">
                <ZoomIn size={16} />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="font-bold text-gray-900 text-base truncate">{member.name}</h4>
              {member.nickname && (
                <span className="text-xs font-semibold bg-blue-100/70 text-blue-800 px-2 py-0.5 rounded-full">
                  ({member.nickname})
                </span>
              )}
              {member.note && (
                <span className="text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200 px-2 py-0.5 rounded-full italic">
                  📝 {member.note}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
              <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${STATUS_STYLE[member.status || 'active'] || STATUS_STYLE.active}`}>
                {STATUS_LABEL[member.status || 'active'] || member.status || 'Aktif'}
              </span>
              <span className="text-[10px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full font-medium">
                {member.gender === 'female' ? 'Perempuan' : 'Laki-laki'}
              </span>
              {age >= 0 && (
                <span className="text-[10px] bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-full font-semibold border border-indigo-100">
                  {age} tahun
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Detail Scrollable Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs sm:text-sm">
          {/* Status badges: Tidak Aktif / Non-IR */}
          {member.status === 'inactive' && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-3 flex items-center gap-2">
              <AlertTriangle size={14} className="text-red-600 shrink-0" />
              <span className="text-xs font-semibold text-red-800">Jemaat Tidak Aktif – tidak muncul di daftar absensi otomatis</span>
            </div>
          )}
          {(member.status === 'visitor' || member.status === 'visitors') && (
            <div className="bg-orange-50 border border-orange-200 rounded-xl p-3 flex items-center gap-2">
              <AlertTriangle size={14} className="text-orange-500 shrink-0" />
              <span className="text-xs font-semibold text-orange-800">Jemaat Visitor – tidak muncul di daftar absensi otomatis</span>
            </div>
          )}
          {(member.ibadah || []).length > 0 && !(member.ibadah || []).includes('IR') && (
            <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-3 flex items-center gap-2">
              <AlertTriangle size={14} className="text-yellow-600 shrink-0" />
              <span className="text-xs font-semibold text-yellow-800">Jemaat ini tidak terdaftar di Ibadah Raya (IR) – tidak muncul di absensi umum</span>
            </div>
          )}
          {/* 1. INFORMASI PERSONAL */}
          <div className="bg-white rounded-xl border border-gray-100 p-3.5 space-y-2.5">
            <h5 className="text-[11px] font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1.5">
              <User size={13} className="text-blue-500" />
              Identitas & Personal
            </h5>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <div>
                <span className="text-[11px] text-gray-500 block">Nama Lengkap</span>
                <span className="font-semibold text-gray-900">{member.name}</span>
              </div>
              <div>
                <span className="text-[11px] text-gray-500 block">Nama Panggilan</span>
                <span className="font-semibold text-gray-900">
                  {member.nickname || <span className="text-gray-400 font-normal">–</span>}
                </span>
              </div>
              {member.note && (
                <div className="sm:col-span-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200">
                  <span className="text-[10px] uppercase font-bold text-amber-700 block">Catatan / Keterangan Khusus</span>
                  <p className="font-semibold text-amber-900 mt-0.5">{member.note}</p>
                </div>
              )}
              <div className="sm:col-span-2">
                <span className="text-[11px] text-gray-500 block">Tempat &amp; Tanggal Lahir</span>
                <span className="font-semibold text-gray-900 flex items-center gap-1 mt-0.5">
                  <Cake size={13} className="text-pink-400 shrink-0" />
                  {member.birthPlace ? `${member.birthPlace}, ` : ''}
                  {birthDateFormatted !== '–' ? birthDateFormatted : '–'}
                  {age >= 0 && <span className="text-gray-500 font-normal ml-1">({age} thn)</span>}
                </span>
              </div>
            </div>
          </div>

          {/* 2. PKS & KOMSEL */}
          <div className="bg-purple-50/50 rounded-xl border border-purple-100 p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <h5 className="text-[11px] font-bold text-purple-700 uppercase tracking-wider flex items-center gap-1.5">
                <Users size={13} className="text-purple-600" />
                Komsel (PKS)
              </h5>
              {member.pksName ? (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-purple-600 text-white shadow-2xs">
                  PKS {member.pksName}
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-500">
                  Non-PKS
                </span>
              )}
            </div>
            <p className="text-[11px] text-purple-900/80">
              {member.pksName
                ? `Terhubung sebagai anggota komsel ${member.pksName}.`
                : 'Belum terdaftar atau belum ditugaskan ke kelompok komsel/PKS.'}
            </p>
          </div>

          {/* 3. KELUARGA & PASANGAN */}
          <div className="bg-white rounded-xl border border-gray-100 p-3.5 space-y-2.5">
            <h5 className="text-[11px] font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1.5">
              <Heart size={13} className="text-rose-500" />
              Keluarga &amp; Relasi
            </h5>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <div>
                <span className="text-[11px] text-gray-500 block">Status Pernikahan</span>
                <span className="font-semibold text-gray-900">
                  {member.maritalStatus ? (maritalStatusLabel[member.maritalStatus] || member.maritalStatus) : '–'}
                </span>
              </div>
              <div>
                <span className="text-[11px] text-gray-500 block">
                  {member.spouseName ? spouseLabel : 'Pasangan (Suami/Istri)'}
                </span>
                <span className="font-semibold text-gray-900">
                  {member.spouseName ? (
                    <span className="text-indigo-600">{member.spouseName}</span>
                  ) : (
                    <span className="text-gray-400 font-normal">–</span>
                  )}
                </span>
              </div>

              {/* Anak-anak jika ada */}
              {member.children && member.children.length > 0 && (
                <div className="sm:col-span-2 border-t border-gray-50 pt-2">
                  <span className="text-[11px] text-gray-500 block mb-1">
                    Anak ({member.children.length}):
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {member.children.map((c, idx) => (
                      <span key={idx} className="bg-slate-50 border border-slate-200 text-slate-800 px-2 py-0.5 rounded-lg text-xs font-medium">
                        {c.name} {c.birthDate ? `(${c.birthDate})` : ''}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Orang Tua jika ada */}
              {member.parentName && (
                <div className="sm:col-span-2 border-t border-gray-50 pt-2">
                  <span className="text-[11px] text-gray-500 block">Orang Tua / Anak Dari:</span>
                  <span className="font-semibold text-gray-900">{member.parentName}</span>
                </div>
              )}
            </div>
          </div>

          {/* 4. KONTAK & ALAMAT */}
          <div className="bg-white rounded-xl border border-gray-100 p-3.5 space-y-2.5">
            <h5 className="text-[11px] font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1.5">
              <Phone size={13} className="text-emerald-500" />
              Kontak &amp; Domisili
            </h5>

            <div className="space-y-2 pt-1">
              {primaryPhone ? (
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[11px] text-gray-500 block">No. WhatsApp / HP</span>
                    <span className="font-semibold text-gray-900 font-mono">{primaryPhone}</span>
                  </div>
                  <a
                    href={`https://wa.me/${primaryPhone.replace(/[^0-9]/g, '').replace(/^0/, '62')}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg font-bold text-xs border border-emerald-200 transition-colors"
                  >
                    <MessageCircle size={12} />
                    <span>Chat WA</span>
                  </a>
                </div>
              ) : (
                <div>
                  <span className="text-[11px] text-gray-500 block">No. WhatsApp / HP</span>
                  <span className="text-gray-400 italic">Belum ada nomor telepon</span>
                </div>
              )}

              {member.email && (
                <div className="pt-1.5 border-t border-gray-50">
                  <span className="text-[11px] text-gray-500 block">Email</span>
                  <span className="text-blue-600 font-medium">{member.email}</span>
                </div>
              )}

              {member.address && (
                <div className="pt-1.5 border-t border-gray-50">
                  <span className="text-[11px] text-gray-500 block">Alamat Domisili</span>
                  <p className="text-gray-700 leading-relaxed flex items-start gap-1 mt-0.5">
                    <MapPin size={13} className="text-rose-500 shrink-0 mt-0.5" />
                    <span>{member.address}</span>
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* 5. KEANGGOTAAN GEREJA & PELAYANAN */}
          {(member.pelayan?.length || member.ibadah?.length || member.baptismStatus) ? (
            <div className="bg-white rounded-xl border border-gray-100 p-3.5 space-y-2.5">
              <h5 className="text-[11px] font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1.5">
                <Church size={13} className="text-indigo-500" />
                Rohani &amp; Pelayanan
              </h5>

              <div className="space-y-2 pt-1">
                {member.baptismStatus && (
                  <div>
                    <span className="text-[11px] text-gray-500 block">Status Baptis</span>
                    <span className="font-semibold text-gray-800">
                      {member.baptismStatus === 'sudah' ? 'Sudah Baptis' : 'Belum Baptis'}
                    </span>
                  </div>
                )}

                {member.ibadah && member.ibadah.length > 0 && (
                  <div>
                    <span className="text-[11px] text-gray-500 block mb-1">Komisi / Ibadah Diikuti:</span>
                    <div className="flex flex-wrap gap-1">
                      {member.ibadah.map(code => (
                        <span key={code} className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100">
                          {IBADAH_LABEL[code] || code}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {member.pelayan && member.pelayan.length > 0 && (
                  <div>
                    <span className="text-[11px] text-gray-500 block mb-1">Bidang Pelayanan:</span>
                    <div className="flex flex-wrap gap-1">
                      {member.pelayan.map(p => (
                        <span key={p} className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-100">
                          {p}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-gray-50 border-t border-gray-100 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 bg-slate-900 hover:bg-slate-800 active:scale-95 text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-xs"
          >
            Tutup
          </button>
        </div>
      </div>

      {/* Pop up Preview Foto Besar */}
      {showPhotoPreview && member.photoUrl && (
        <div
          className="fixed inset-0 z-60 flex items-center justify-center bg-black/85 p-3 sm:p-6 backdrop-blur-md animate-in fade-in duration-200"
          onClick={(e) => {
            e.stopPropagation();
            setShowPhotoPreview(false);
          }}
        >
          <div
            className="relative max-w-2xl sm:max-w-3xl w-full bg-slate-900/95 rounded-3xl overflow-hidden shadow-2xl border border-white/20 p-4 sm:p-6 flex flex-col items-center max-h-[94vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header / Tombol Close */}
            <div className="w-full flex items-center justify-between pb-3 sm:pb-4 border-b border-white/10 text-white shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="font-bold text-sm sm:text-base truncate text-white">
                  Foto {member.name}
                </span>
                {member.nickname && (
                  <span className="text-xs bg-white/15 px-2 py-0.5 rounded-full text-blue-200 shrink-0">
                    ({member.nickname})
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={member.photoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-1.5 sm:p-2 text-white/80 hover:text-white hover:bg-white/10 rounded-full transition-colors cursor-pointer"
                  title="Buka Foto Asli"
                >
                  <ExternalLink size={18} />
                </a>
                <button
                  type="button"
                  onClick={() => setShowPhotoPreview(false)}
                  className="p-1.5 sm:p-2 text-white/80 hover:text-white hover:bg-white/10 rounded-full transition-colors cursor-pointer"
                  title="Tutup Foto"
                >
                  <X size={22} />
                </button>
              </div>
            </div>

            {/* Container Foto Besar */}
            <div className="relative my-3 sm:my-4 flex items-center justify-center w-full flex-1 min-h-[280px] max-h-[76vh] overflow-hidden rounded-2xl bg-black/50 p-2">
              <img
                src={member.photoUrl}
                alt={member.name}
                className="max-h-[74vh] w-auto max-w-full object-contain rounded-xl shadow-2xl transition-transform duration-200"
              />
            </div>

            {/* Tombol Tutup Bawah */}
            <div className="w-full flex items-center justify-end gap-3 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowPhotoPreview(false)}
                className="w-full sm:w-auto px-6 py-2.5 bg-white/15 hover:bg-white/25 active:scale-98 text-white rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer border border-white/20"
              >
                Tutup Foto
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Calendar Picker Modal ──────────────────────────────────────────────────
function CalendarModal({
  isOpen,
  onClose,
  selectedDate,
  onSelectDate,
  sessions,
}: {
  isOpen: boolean;
  onClose: () => void;
  selectedDate: string;
  onSelectDate: (date: string) => void;
  sessions: Session[];
}) {
  const initialDate = selectedDate ? new Date(selectedDate) : new Date();
  const [viewYear, setViewYear] = useState(initialDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(initialDate.getMonth() + 1);

  useEffect(() => {
    if (selectedDate && isOpen) {
      const parts = selectedDate.split('-').map(Number);
      if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1])) {
        setViewYear(parts[0]);
        setViewMonth(parts[1]);
      }
    }
  }, [selectedDate, isOpen]);

  if (!isOpen) return null;


  const prevMonth = () => {
    if (viewMonth === 1) { setViewMonth(12); setViewYear(y => y - 1); }
    else setViewMonth(m => m - 1);
  };

  const nextMonth = () => {
    if (viewMonth === 12) { setViewMonth(1); setViewYear(y => y + 1); }
    else setViewMonth(m => m + 1);
  };

  // Build days grid for viewMonth & viewYear
  const firstDayOfMonth = new Date(viewYear, viewMonth - 1, 1);
  const startDay = firstDayOfMonth.getDay(); // 0 is Sun, 1 is Mon
  const offset = startDay === 0 ? 6 : startDay - 1; // Mon = 0, Sun = 6

  const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
  const days: { dateStr: string; dayNum: number; isCurrentMonth: boolean; isSunday: boolean }[] = [];

  // Current month days
  for (let i = 1; i <= daysInMonth; i++) {
    const d = new Date(viewYear, viewMonth - 1, i);
    const dateStr = fmt(d);
    days.push({
      dateStr,
      dayNum: i,
      isCurrentMonth: true,
      isSunday: d.getDay() === 0,
    });
  }

  const selectedWeek = getWeekInfo(selectedDate);
  const todayStr = fmt(new Date());

  // Quick map of sessions by date (sum Pagi + Sore if both exist on the same date)
  const sessionMap = new Map<string, { total: number; pagi?: number; sore?: number }>();
  sessions.forEach(s => {
    const count = (s.presentIds || []).length;
    const prev = sessionMap.get(s.date) || { total: 0 };
    const slot = getSessionSlot(s);
    const next = {
      ...prev,
      total: prev.total + count,
      ...(slot === 'pagi' || slot === 'legacy' ? { pagi: (prev.pagi ?? 0) + count } : {}),
      ...(slot === 'sore' ? { sore: (prev.sore ?? 0) + count } : {}),
    };
    sessionMap.set(s.date, next);
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 bg-gray-50/80">
          <div className="flex items-center gap-2">
            <CalendarIcon size={18} className="text-blue-600" />
            <h3 className="font-bold text-gray-900 text-sm">Kalender Kehadiran & Sesi</h3>
          </div>
          <button onClick={onClose} className="p-1 rounded-lg text-gray-400 hover:text-gray-600 cursor-pointer">
            <X size={18} />
          </button>
        </div>

        {/* Modern Month & Year Slider Selector */}
        <div className="p-4 sm:p-5 space-y-4">
          {/* Year Slider / Quick Jump */}
          <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-3 space-y-2">
            <div className="flex items-center justify-between gap-1">
              <button 
                type="button" 
                onClick={() => setViewYear(y => Math.max(2015, y - 5))} 
                className="px-2 py-1 rounded-xl hover:bg-white text-slate-600 hover:text-indigo-600 transition-colors cursor-pointer border border-transparent hover:border-slate-200 text-xs font-bold"
                title="-5 Tahun"
              >
                &laquo; 5th
              </button>
              <button 
                type="button" 
                onClick={() => setViewYear(y => Math.max(2015, y - 1))} 
                className="p-1.5 rounded-xl hover:bg-white text-slate-600 hover:text-indigo-600 transition-colors cursor-pointer border border-transparent hover:border-slate-200"
                title="Tahun Sebelumnya"
              >
                <ChevronLeft size={16} />
              </button>

              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Tahun:</span>
                <select
                  value={viewYear}
                  onChange={e => setViewYear(Number(e.target.value))}
                  className="bg-white border border-slate-200 rounded-xl px-3 py-1 text-sm font-extrabold text-indigo-900 focus:outline-none focus:ring-2 focus:ring-indigo-400 cursor-pointer shadow-2xs"
                >
                  {Array.from({ length: 30 }, (_, i) => 2015 + i).map(y => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>

              <button 
                type="button" 
                onClick={() => setViewYear(y => Math.min(2045, y + 1))} 
                className="p-1.5 rounded-xl hover:bg-white text-slate-600 hover:text-indigo-600 transition-colors cursor-pointer border border-transparent hover:border-slate-200"
                title="Tahun Selanjutnya"
              >
                <ChevronRight size={16} />
              </button>
              <button 
                type="button" 
                onClick={() => setViewYear(y => Math.min(2045, y + 5))} 
                className="px-2 py-1 rounded-xl hover:bg-white text-slate-600 hover:text-indigo-600 transition-colors cursor-pointer border border-transparent hover:border-slate-200 text-xs font-bold"
                title="+5 Tahun"
              >
                5th &raquo;
              </button>
            </div>

            <div className="pt-1">
              <div className="flex items-center justify-between text-[10px] font-bold text-slate-400 mb-1 px-1">
                <span>2015</span>
                <span className="text-indigo-700 font-extrabold text-xs bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded-md">
                  Geser Tahun: {viewYear}
                </span>
                <span>2045</span>
              </div>
              <input
                type="range"
                min={2015}
                max={2045}
                value={viewYear}
                onChange={e => setViewYear(Number(e.target.value))}
                className="w-full h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-indigo-600 transition-all"
              />
            </div>
          </div>

          {/* Month Slider & Navigator */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700">Pilih Bulan</span>
              <span className="text-xs font-extrabold text-indigo-700 bg-indigo-50 border border-indigo-100 px-2.5 py-0.5 rounded-lg">
                {monthLabel(viewYear, viewMonth)}
              </span>
            </div>

            {/* Quick 12-Month Pills Slider */}
            <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
              {['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'].map((mName, idx) => {
                const mNum = idx + 1;
                const isSelected = viewMonth === mNum;
                return (
                  <button
                    key={mNum}
                    type="button"
                    onClick={() => setViewMonth(mNum)}
                    className={`py-1.5 px-1 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-600 text-white shadow-xs scale-102 ring-2 ring-indigo-400/30'
                        : 'bg-slate-50 text-slate-600 hover:bg-slate-100 border border-slate-200/70'
                    }`}
                  >
                    {mName}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Day Names */}
          <div className="grid grid-cols-7 gap-1 text-center text-xs font-bold text-slate-400 pt-2 border-t border-slate-100">
            <span>Sen</span><span>Sel</span><span>Rab</span><span>Kam</span><span>Jum</span><span>Sab</span><span className="text-rose-500 font-extrabold">Min</span>
          </div>

          {/* Day Cells */}
          <div className="grid grid-cols-7 gap-1.5">
            {Array.from({ length: offset }).map((_, idx) => (
              <div key={`empty-${idx}`} className="h-14 rounded-xl opacity-0" />
            ))}

            {days.map(d => {
              const info = sessionMap.get(d.dateStr);
              const count = info?.total;
              const inSelectedWeek = selectedWeek.dates.includes(d.dateStr);
              const isSelectedDate = selectedDate === d.dateStr;
              const isToday = d.dateStr === todayStr;
              const hasSplitCounts = info && info.pagi !== undefined && info.sore !== undefined;
              const tooltipTitle = info
                ? hasSplitCounts
                  ? `Pagi: ${info.pagi} · Sore: ${info.sore} (Total: ${info.total} hadir)`
                  : info.sore !== undefined && info.pagi === undefined
                  ? `Sesi Sore: ${info.sore} hadir`
                  : `${info.total} jemaat hadir`
                : undefined;

              return (
                <button
                  key={d.dateStr}
                  type="button"
                  onClick={() => {
                    onSelectDate(d.dateStr);
                    onClose();
                  }}
                  title={tooltipTitle}
                  className={`min-h-[60px] rounded-xl p-1 flex flex-col items-center justify-between transition-all cursor-pointer border ${
                    isSelectedDate
                      ? 'bg-blue-600 text-white border-blue-600 shadow-md font-bold'
                      : inSelectedWeek
                      ? 'bg-blue-50 border-blue-200 text-blue-900 font-medium'
                      : d.isSunday
                      ? 'bg-rose-50/50 border-rose-100 text-rose-700 hover:bg-rose-50'
                      : 'border-gray-100 hover:border-gray-200 hover:bg-gray-50 text-gray-700'
                  } ${isToday && !isSelectedDate ? 'ring-2 ring-blue-400' : ''}`}
                >
                  <span className="text-xs leading-none">{d.dayNum}</span>
                  {count !== undefined ? (
                    hasSplitCounts ? (
                      <div className="flex flex-col items-center gap-0.5 w-full">
                        <span
                          className={`text-[8px] px-1.5 py-0.2 rounded-full font-bold leading-tight ${
                            isSelectedDate
                              ? 'bg-amber-300 text-amber-950'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          P: {info.pagi}
                        </span>
                        <span
                          className={`text-[8px] px-1.5 py-0.2 rounded-full font-bold leading-tight ${
                            isSelectedDate
                              ? 'bg-white text-indigo-800'
                              : 'bg-indigo-100 text-indigo-800'
                          }`}
                        >
                          S: {info.sore}
                        </span>
                      </div>
                    ) : (
                      <span
                        className={`text-[9px] px-1 py-0.5 rounded-full font-bold leading-none ${
                          isSelectedDate
                            ? 'bg-white text-blue-700'
                            : 'bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        {count}
                      </span>
                    )
                  ) : d.isSunday ? (
                    <span className="text-[8px] text-gray-300">ibadah</span>
                  ) : (
                    <span className="h-2" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="mt-4 pt-3 border-t border-gray-100 flex items-center justify-between text-xs text-gray-500">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" />
              <span>Ada Data Absen</span>
            </div>
            <button
              type="button"
              onClick={() => {
                onSelectDate(todayStr);
                onClose();
              }}
              className="text-blue-600 font-semibold hover:underline cursor-pointer"
            >
              Pilih Hari Ini
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Custom Tooltip for Chart ────────────────────────────────────────────────
function CustomChartTooltip({ active, payload }: any) {
  if (active && payload && payload.length) {
    const data = payload[0].payload;
    const delta = data.delta || 0;
    return (
      <div className="bg-gray-900/95 backdrop-blur-xs text-white p-3 rounded-xl shadow-xl text-xs space-y-1.5 border border-gray-800 min-w-44 animate-in fade-in zoom-in-95">
        <p className="font-semibold text-gray-100">{data.fullLabel || data.label}</p>
        <div className="flex items-center justify-between gap-3 pt-1 border-t border-gray-800">
          <span className="text-gray-400">Total Hadir:</span>
          <span className="font-bold text-emerald-400 text-sm">{data.hadir} kali hadir</span>
        </div>
        {(data.pagiCount > 0 || data.soreCount > 0) && (
          <div className="flex items-center justify-between gap-3 text-[11px] text-gray-300 bg-gray-800/70 px-2 py-1 rounded-lg">
            <span>Pagi: <strong className="text-amber-300">{data.pagiCount || 0}</strong></span>
            <span>Sore: <strong className="text-indigo-300">{data.soreCount || 0}</strong></span>
          </div>
        )}
        {delta !== 0 && (
          <div className="flex items-center justify-between gap-3 text-[11px]">
            <span className="text-gray-400">Perubahan:</span>
            <span className={`font-semibold ${delta > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {delta > 0 ? `+${delta} (Naik)` : `${delta} (Turun)`}
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-3 text-[11px] text-gray-400">
          <span>Jemaat Baru:</span>
          <span className="font-semibold text-blue-300">
            +{data.newMembers || 0} orang
          </span>
        </div>
        {data.totalMembers > 0 && (
          <div className="flex items-center justify-between gap-3 text-[11px] text-gray-400">
            <span>Persentase:</span>
            <span className="font-semibold text-gray-200">
              {Math.round((data.hadir / data.totalMembers) * 100)}%
            </span>
          </div>
        )}
      </div>
    );
  }
  return null;
}

// ─── Daily Input Tab ─────────────────────────────────────────────────────────
function DailyInput({
  members,
  sessions,
  setSessions,
  onSessionSaved,
  canEdit,
  date,
  setDate,
  sessionSlot,
  setSessionSlot,
  onGoToReport,
  unlockedSessionId,
  onUnlockSession,
  onLockSession,
}: {
  members: Member[];
  sessions: Session[];
  setSessions: React.Dispatch<React.SetStateAction<Session[]>>;
  onSessionSaved: () => void;
  canEdit: boolean;
  date: string;
  setDate: (d: string) => void;
  sessionSlot: WorshipSessionSlot;
  setSessionSlot: (slot: WorshipSessionSlot) => void;
  onGoToReport?: () => void;
  unlockedSessionId?: string | null;
  onUnlockSession?: (sessionId: string) => void;
  onLockSession?: () => void;
}) {
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [filter, setFilter] = useState<'all' | 'hadir' | 'absen'>('all');
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [saveSuccessNotice, setSaveSuccessNotice] = useState('');
  const [selectedMemberForInfo, setSelectedMemberForInfo] = useState<Member | null>(null);

  const pagiSession = useMemo(() => findSessionForDateAndSlot(sessions, date, 'pagi'), [sessions, date]);
  const soreSession = useMemo(() => findSessionForDateAndSlot(sessions, date, 'sore'), [sessions, date]);
  const existingSession = sessionSlot === 'pagi' ? pagiSession : soreSession;
  const otherSession = sessionSlot === 'pagi' ? soreSession : pagiSession;
  const sessionId = useMemo(
    () => existingSession?.id || getDefaultSessionId(date, sessionSlot),
    [existingSession, date, sessionSlot]
  );
  const sessionLabel = sessionSlot === 'pagi' ? 'Sesi Pagi' : 'Sesi Sore';
  const otherSessionLabel = sessionSlot === 'pagi' ? 'Sesi Sore' : 'Sesi Pagi';
  const otherPresentSet = useMemo(() => new Set(otherSession?.presentIds || []), [otherSession]);

  // Session is considered officially locked if saved on server AND NOT explicitly unlocked via Laporan tab
  const isSessionLocked = useMemo(() => {
    if (!existingSession) return false;
    return unlockedSessionId !== sessionId;
  }, [existingSession, unlockedSessionId, sessionId]);

  const [present, setPresent] = useState<Set<string>>(() => new Set(existingSession?.presentIds || []));
  const [saved, setSaved] = useState<boolean>(() => !!existingSession);
  const [isEditing, setIsEditing] = useState<boolean>(() => !existingSession || unlockedSessionId === sessionId);

  // Track if user has modified present state compared to last loaded server state
  const isDirtyRef = useRef(false);
  // Track IDs that were explicitly unchecked/removed by this admin during active editing session
  const explicitlyUncheckedRef = useRef<Set<string>>(new Set());

  // When date or session changes, reset isDirtyRef and explicitlyUncheckedRef so the new session's existing state is loaded
  useEffect(() => {
    isDirtyRef.current = false;
    explicitlyUncheckedRef.current.clear();
  }, [sessionId]);

  // Load or merge session updates from external sources (e.g. background polling / other admins)
  useEffect(() => {
    const s = findSessionForDateAndSlot(sessions, date, sessionSlot);
    const serverPresent = s?.presentIds || [];

    if (!isDirtyRef.current) {
      setPresent(new Set(serverPresent));
      setSaved(!!s);
      setIsEditing(!s || unlockedSessionId === sessionId);
    } else {
      // Admin is actively editing! Perform live smart merge so incoming checkmarks from other admins
      // appear automatically without wiping out current admin's in-progress checks or re-adding explicitly unchecked members.
      setPresent(prev => {
        const next = new Set(prev);
        serverPresent.forEach(id => {
          if (!explicitlyUncheckedRef.current.has(id)) {
            next.add(id);
          }
        });
        return next;
      });
    }
    setSaveSuccessNotice('');
  }, [sessionId, sessions, unlockedSessionId, date, sessionSlot]);

  const toggle = (id: string) => {
    if (!canEdit || isSessionLocked) return;
    isDirtyRef.current = true;
    setIsEditing(true);
    setSaved(false);
    setSaveSuccessNotice('');
    setPresent(prev => {
      const n = new Set(prev);
      if (n.has(id)) {
        n.delete(id);
        explicitlyUncheckedRef.current.add(id);
      } else {
        n.add(id);
        explicitlyUncheckedRef.current.delete(id);
      }
      return n;
    });
  };

  const [viewMode, setViewMode] = useState<'individual' | 'family'>('individual');
  const [singleFilterScope, setSingleFilterScope] = useState<'single_only' | 'all'>('single_only');
  const [expandedFamilies, setExpandedFamilies] = useState<Set<string>>(new Set());
  const [showFaceScanner, setShowFaceScanner] = useState(false);

  // Callback from AI Face Recognition Scanner to mark member present
  const handleFaceScanPresent = useCallback((memberId: string) => {
    if (!canEdit || isSessionLocked) return;
    isDirtyRef.current = true;
    setIsEditing(true);
    setSaved(false);
    explicitlyUncheckedRef.current.delete(memberId);
    setPresent(prev => {
      const next = new Set(prev);
      next.add(memberId);
      return next;
    });
  }, [canEdit, isSessionLocked]);

  // Custom family links persisted in database: array of { id1, id2 }
  const [customFamilyLinks, setCustomFamilyLinks] = useState<Array<{ id1: string; id2: string }>>([]);
  // Custom unlinks / exclusions persisted in database: array of { memberId, familyKey }
  const [customFamilyUnlinks, setCustomFamilyUnlinks] = useState<Array<{ memberId: string; familyKey: string }>>([]);
  // Role overrides: map of memberId (or familyKey:memberId) -> 'parent' | 'child' | 'grandchild'
  const [familyRoleOverrides, setFamilyRoleOverrides] = useState<Record<string, 'parent' | 'child' | 'grandchild'>>({});
  // Explicit custom family cards for members who were standalone: array of memberId
  const [customFamilyCardMembers, setCustomFamilyCardMembers] = useState<string[]>([]);

  const [isLinkingMember, setIsLinkingMember] = useState(false);
  const [linkTargetFamily, setLinkTargetFamily] = useState<AttendanceFamilyGroup | null>(null);
  const [linkTargetCategory, setLinkTargetCategory] = useState<'parent' | 'child' | 'grandchild'>('child');
  const [linkMemberSearch, setLinkMemberSearch] = useState('');
  const [savingLink, setSavingLink] = useState(false);

  // Modal to create a new family card from any standalone member
  const [isCreatingFamilyCard, setIsCreatingFamilyCard] = useState(false);
  const [createFamilyCardSearch, setCreateFamilyCardSearch] = useState('');

  const [recentlyEditedFamilyKey, setRecentlyEditedFamilyKey] = useState<string | null>(null);
  const [keepModalOpenAfterAdd, setKeepModalOpenAfterAdd] = useState(false);

  // Manual Add: tambah jemaat non-rutin / visitor ke sesi ini
  const [isManualAddOpen, setIsManualAddOpen] = useState(false);
  const [manualAddSearch, setManualAddSearch] = useState('');

  // Per-Family Lock (default: ALL families are LOCKED; only Super Admin can unlock a family card to edit its structure)
  const { user: currentAuthUser } = useAuth();
  const isSuperAdmin = currentAuthUser?.role === 'super_admin';
  const [unlockedFamilyKeys, setUnlockedFamilyKeys] = useState<Set<string>>(new Set());
  const toggleFamilyLock = (familyKey: string) => {
    if (!isSuperAdmin) return;
    setUnlockedFamilyKeys(prev => {
      const next = new Set(prev);
      if (next.has(familyKey)) next.delete(familyKey);
      else next.add(familyKey);
      return next;
    });
  };

  // Load persisted custom family links, unlinks, role overrides, and explicit family cards on mount
  useEffect(() => {
    (async () => {
      try {
        const [{ data: linksData }, { data: unlinksData }, { data: rolesData }, { data: customCardsData }] = await Promise.all([
          supabaseAdmin.from(KV).select('value').eq('key', 'attendance:custom_family_links').maybeSingle(),
          supabaseAdmin.from(KV).select('value').eq('key', 'attendance:custom_family_unlinks').maybeSingle(),
          supabaseAdmin.from(KV).select('value').eq('key', 'attendance:custom_family_roles').maybeSingle(),
          supabaseAdmin.from(KV).select('value').eq('key', 'attendance:custom_family_cards').maybeSingle(),
        ]);
        if (linksData?.value && Array.isArray(linksData.value)) {
          setCustomFamilyLinks(linksData.value);
        }
        if (unlinksData?.value && Array.isArray(unlinksData.value)) {
          setCustomFamilyUnlinks(unlinksData.value);
        }
        if (rolesData?.value && typeof rolesData.value === 'object') {
          setFamilyRoleOverrides(rolesData.value);
        }
        if (customCardsData?.value && Array.isArray(customCardsData.value)) {
          setCustomFamilyCardMembers(customCardsData.value);
        }
      } catch (err) {
        console.warn('Failed to load custom family links/unlinks/roles:', err);
      }
    })();
  }, []);

  // Save custom family link: links a member from congregation data to a family under a specific category
  const handleAddMemberToFamily = async (
    selectedMember: Member,
    category: 'parent' | 'child' | 'grandchild',
    keepModalOpen: boolean = keepModalOpenAfterAdd
  ) => {
    if (!linkTargetFamily || !selectedMember) return;
    // Prefer the explicit card owner or key or first member as the anchor
    const anchorMember = (linkTargetFamily.key && linkTargetFamily.allMembers.find(m => m.id === linkTargetFamily.key)) ||
                         linkTargetFamily.allMembers.find(m => customFamilyCardMembers.includes(m.id)) ||
                         linkTargetFamily.parents[0] ||
                         linkTargetFamily.allMembers[0];
    if (!anchorMember || anchorMember.id === selectedMember.id) return;

    setSavingLink(true);
    try {
      // 1. Clean up any previous links involving selectedMember so they aren't dragged to this family
      const cleanedLinks = customFamilyLinks.filter(l => l.id1 !== selectedMember.id && l.id2 !== selectedMember.id);
      const newLinks = [...cleanedLinks, { id1: anchorMember.id, id2: selectedMember.id }];

      // 2. Remove any unlink entries for this member so they are not suppressed
      const newUnlinks = customFamilyUnlinks.filter(u => u.memberId !== selectedMember.id);

      // 3. If selectedMember had their own custom standalone family card, remove it now that they are part of another family
      const newCustomCards = customFamilyCardMembers.filter(id => id !== selectedMember.id);

      // 4. Store category role override under all possible lookup keys:
      // - under anchorMember.id:selectedMember.id
      // - under linkTargetFamily.key:selectedMember.id
      // - directly under selectedMember.id
      const newRoles = {
        ...familyRoleOverrides,
        [`${linkTargetFamily.key}:${selectedMember.id}`]: category,
        [`${anchorMember.id}:${selectedMember.id}`]: category,
        [selectedMember.id]: category,
      };

      await Promise.all([
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_links',
          value: newLinks,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_unlinks',
          value: newUnlinks,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_roles',
          value: newRoles,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_cards',
          value: newCustomCards,
          updated_at: new Date().toISOString(),
        })
      ]);

      setCustomFamilyLinks(newLinks);
      setCustomFamilyUnlinks(newUnlinks);
      setFamilyRoleOverrides(newRoles);
      setCustomFamilyCardMembers(newCustomCards);

      const targetKey = linkTargetFamily.key;

      // Keep this family explicitly expanded across renders
      setExpandedFamilies(prev => {
        const next = new Set(prev);
        next.add(targetKey);
        linkTargetFamily.allMembers.forEach(m => next.add(m.id));
        next.add(selectedMember.id);
        next.add(anchorMember.id);
        return next;
      });

      // Highlight this family card so user immediately sees their place
      setRecentlyEditedFamilyKey(targetKey);
      setTimeout(() => setRecentlyEditedFamilyKey(null), 5000);

      const categoryLabel = category === 'parent' ? 'Orang Tua / Pasangan' : category === 'child' ? 'Anak' : 'Cucu';
      setSaveSuccessNotice(`${selectedMember.name} berhasil ditambahkan sebagai ${categoryLabel} di ${linkTargetFamily.familyName}!`);
      setTimeout(() => setSaveSuccessNotice(''), 3500);

      if (keepModalOpen) {
        // Update local modal target family so candidate list refreshes and user can add another person right away
        setLinkTargetFamily(prev => {
          if (!prev) return null;
          return {
            ...prev,
            allMembers: [...prev.allMembers, selectedMember],
            parents: category === 'parent' ? [...prev.parents, selectedMember] : prev.parents,
            children: category === 'child' ? [...prev.children, selectedMember] : prev.children,
            grandchildren: category === 'grandchild' ? [...prev.grandchildren, selectedMember] : prev.grandchildren,
          };
        });
        setLinkMemberSearch('');
      } else {
        setIsLinkingMember(false);
        setLinkTargetFamily(null);
        setLinkMemberSearch('');

        // Smooth scroll back to this family card!
        setTimeout(() => {
          const el = document.getElementById(`family-card-${targetKey}`) ||
                     document.querySelector(`[data-family-key="${targetKey}"]`);
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }, 150);
      }
    } catch (err) {
      console.error('Failed to save custom family link:', err);
      alert('Gagal menambahkan anggota keluarga. Silakan coba lagi.');
    } finally {
      setSavingLink(false);
    }
  };

  // Create a new family card from a standalone member (e.g. Andreos)
  const handleCreateFamilyCard = async (targetMember: Member) => {
    try {
      setSavingLink(true);
      const newCustomCards = Array.from(new Set([...customFamilyCardMembers, targetMember.id]));
      
      // If targetMember was previously in another family cluster, remove any unlinks or links that conflict
      const previousGroup = allFamilyGroups.find(g => g.allMembers.some(m => m.id === targetMember.id));
      let newUnlinks = customFamilyUnlinks.filter(u => u.memberId !== targetMember.id);
      if (previousGroup && previousGroup.key !== targetMember.id) {
        newUnlinks.push({ memberId: targetMember.id, familyKey: previousGroup.key });
      }

      // Auto-sync spouse and children into links & roles if found in congregation data
      let newLinks = [...customFamilyLinks];
      let newRoles = { ...familyRoleOverrides, [targetMember.id]: 'parent' as const };

      // Helper function to find matched member in members list
      const findMatchInAll = (nameQuery?: string): Member | undefined => {
        if (!nameQuery) return undefined;
        const qTrim = nameQuery.toLowerCase().trim();
        // Exact name or nickname match
        let found = members.find(m => 
          m.name.toLowerCase().trim() === qTrim ||
          (m.nickname && m.nickname.toLowerCase().trim() === qTrim)
        );
        if (found) return found;

        // Substring match
        if (qTrim.length >= 3) {
          const list = members.filter(m => 
            m.name.toLowerCase().includes(qTrim) ||
            qTrim.includes(m.name.toLowerCase()) ||
            (m.nickname && qTrim.includes(m.nickname.toLowerCase()))
          );
          if (list.length === 1) return list[0];
        }
        return undefined;
      };

      // Auto-detect spouse
      if (targetMember.spouseName && targetMember.spouseName.trim()) {
        const spouse = findMatchInAll(targetMember.spouseName);
        if (spouse && spouse.id !== targetMember.id) {
          newUnlinks = newUnlinks.filter(u => u.memberId !== spouse.id);
          newLinks = newLinks.filter(l => l.id1 !== spouse.id && l.id2 !== spouse.id);
          newLinks.push({ id1: targetMember.id, id2: spouse.id });
          newRoles[`${targetMember.id}:${spouse.id}`] = 'parent';
          newRoles[spouse.id] = 'parent';
        }
      }

      // Auto-detect children from targetMember.children array
      if (Array.isArray(targetMember.children) && targetMember.children.length > 0) {
        for (const c of targetMember.children) {
          if (c?.name && c.name.trim()) {
            const child = findMatchInAll(c.name);
            if (child && child.id !== targetMember.id) {
              newUnlinks = newUnlinks.filter(u => u.memberId !== child.id);
              newLinks = newLinks.filter(l => l.id1 !== child.id && l.id2 !== child.id);
              newLinks.push({ id1: targetMember.id, id2: child.id });
              newRoles[`${targetMember.id}:${child.id}`] = 'child';
              newRoles[child.id] = 'child';
            }
          }
        }
      }

      // Reverse check: check if any other member has targetMember as parent or spouse
      for (const other of members) {
        if (other.id === targetMember.id) continue;
        if (other.spouseName && findMatchInAll(other.spouseName)?.id === targetMember.id) {
          newUnlinks = newUnlinks.filter(u => u.memberId !== other.id);
          newLinks = newLinks.filter(l => l.id1 !== other.id && l.id2 !== other.id);
          newLinks.push({ id1: targetMember.id, id2: other.id });
          newRoles[`${targetMember.id}:${other.id}`] = 'parent';
          newRoles[other.id] = 'parent';
        } else if (other.parentId === targetMember.id || (other.parentName && findMatchInAll(other.parentName)?.id === targetMember.id)) {
          newUnlinks = newUnlinks.filter(u => u.memberId !== other.id);
          newLinks = newLinks.filter(l => l.id1 !== other.id && l.id2 !== other.id);
          newLinks.push({ id1: targetMember.id, id2: other.id });
          newRoles[`${targetMember.id}:${other.id}`] = 'child';
          newRoles[other.id] = 'child';
        }
      }

      // Persist to KV
      await Promise.all([
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_cards',
          value: newCustomCards,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_links',
          value: newLinks,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_unlinks',
          value: newUnlinks,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_roles',
          value: newRoles,
          updated_at: new Date().toISOString(),
        })
      ]);

      setCustomFamilyCardMembers(newCustomCards);
      setCustomFamilyLinks(newLinks);
      setCustomFamilyUnlinks(newUnlinks);
      setFamilyRoleOverrides(newRoles);
      setIsCreatingFamilyCard(false);
      setCreateFamilyCardSearch('');

      // Reset filters so the new card is never hidden by search / attendance filter
      setFilter('all');
      setSearch('');

      // Auto-switch to Family view and expand the new card
      setViewMode('family');
      setExpandedFamilies(prev => {
        const next = new Set(prev);
        next.add(targetMember.id);
        return next;
      });

      setRecentlyEditedFamilyKey(targetMember.id);
      setTimeout(() => setRecentlyEditedFamilyKey(null), 5000);

      setSaveSuccessNotice(`Kartu Keluarga untuk ${targetMember.name} berhasil dibuat! Anda sekarang bisa klik "+ Tambah Anggota" untuk menambahkan istri/anak.`);
      setTimeout(() => setSaveSuccessNotice(''), 4500);

      // Scroll to newly created card
      setTimeout(() => {
        const el = document.getElementById(`family-card-${targetMember.id}`) ||
                   document.querySelector(`[data-family-key="${targetMember.id}"]`) ||
                   document.querySelector(`[data-member-ids*="${targetMember.id}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 300);
    } catch (err) {
      console.error('Failed to create custom family card:', err);
      alert('Gagal membuat kartu keluarga. Silakan coba lagi.');
    } finally {
      setSavingLink(false);
    }
  };

  // Remove a member from a family card or delete the family card
  const handleRemoveMemberFromFamily = async (memberToRemove: Member, family: AttendanceFamilyGroup) => {
    const isSingleMemberFamily = family.allMembers.length <= 1;
    const confirmMessage = isSingleMemberFamily
      ? `Hapus Kartu Keluarga ${family.familyName} dan kembalikan ${memberToRemove.name} ke daftar jemaat single?`
      : `Keluarkan ${memberToRemove.name} dari ${family.familyName}?`;

    const confirmRemove = window.confirm(confirmMessage);
    if (!confirmRemove) return;

    try {
      // 1. Remove any custom link involving this member
      const newLinks = customFamilyLinks.filter(l => l.id1 !== memberToRemove.id && l.id2 !== memberToRemove.id);
      
      // 2. Add an explicit unlink rule for this member and family
      const newUnlinks = [
        ...customFamilyUnlinks.filter(u => !(u.memberId === memberToRemove.id && u.familyKey === family.key)),
        { memberId: memberToRemove.id, familyKey: family.key }
      ];

      // 3. Remove role override
      const newRoles = { ...familyRoleOverrides };
      delete newRoles[`${family.key}:${memberToRemove.id}`];
      delete newRoles[memberToRemove.id];

      // 4. If this family was created from customFamilyCardMembers, remove it from customFamilyCardMembers
      const newCustomCards = customFamilyCardMembers.filter(id => id !== memberToRemove.id && (!isSingleMemberFamily || id !== family.key));

      await Promise.all([
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_links',
          value: newLinks,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_unlinks',
          value: newUnlinks,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_roles',
          value: newRoles,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_cards',
          value: newCustomCards,
          updated_at: new Date().toISOString(),
        })
      ]);

      setCustomFamilyLinks(newLinks);
      setCustomFamilyUnlinks(newUnlinks);
      setFamilyRoleOverrides(newRoles);
      setCustomFamilyCardMembers(newCustomCards);

      setSaveSuccessNotice(isSingleMemberFamily 
        ? `Kartu Keluarga ${family.familyName} berhasil dihapus!` 
        : `${memberToRemove.name} berhasil dikeluarkan dari ${family.familyName}`
      );
      setTimeout(() => setSaveSuccessNotice(''), 3500);
    } catch (err) {
      console.error('Failed to remove member from family:', err);
      alert('Gagal mengeluarkan anggota keluarga. Silakan coba lagi.');
    }
  };

  // Delete an entire family card
  const handleDeleteFamilyCard = async (family: AttendanceFamilyGroup) => {
    const confirmDelete = window.confirm(`Hapus Kartu Keluarga "${family.familyName}" dan kembalikan seluruh anggotanya ke daftar jemaat individual?`);
    if (!confirmDelete) return;

    try {
      const memberIds = new Set(family.allMembers.map(m => m.id));
      const newLinks = customFamilyLinks.filter(l => !memberIds.has(l.id1) && !memberIds.has(l.id2));
      const newUnlinks = [
        ...customFamilyUnlinks.filter(u => !memberIds.has(u.memberId) && u.familyKey !== family.key),
        ...family.allMembers.map(m => ({ memberId: m.id, familyKey: family.key }))
      ];
      const newRoles = { ...familyRoleOverrides };
      for (const m of family.allMembers) {
        delete newRoles[`${family.key}:${m.id}`];
        delete newRoles[m.id];
      }
      const newCustomCards = customFamilyCardMembers.filter(id => !memberIds.has(id) && id !== family.key);

      await Promise.all([
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_links',
          value: newLinks,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_unlinks',
          value: newUnlinks,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_roles',
          value: newRoles,
          updated_at: new Date().toISOString(),
        }),
        supabaseAdmin.from(KV).upsert({
          key: 'attendance:custom_family_cards',
          value: newCustomCards,
          updated_at: new Date().toISOString(),
        })
      ]);

      setCustomFamilyLinks(newLinks);
      setCustomFamilyUnlinks(newUnlinks);
      setFamilyRoleOverrides(newRoles);
      setCustomFamilyCardMembers(newCustomCards);

      setSaveSuccessNotice(`Kartu Keluarga "${family.familyName}" berhasil dihapus!`);
      setTimeout(() => setSaveSuccessNotice(''), 3500);
    } catch (err) {
      console.error('Failed to delete family card:', err);
      alert('Gagal menghapus kartu keluarga. Silakan coba lagi.');
    }
  };

  // Drag and drop states for moving members between categories
  const [draggingMember, setDraggingMember] = useState<{
    member: Member;
    familyKey: string;
    currentCategory: 'parent' | 'child' | 'grandchild';
  } | null>(null);
  const [dragOverZone, setDragOverZone] = useState<string | null>(null);

  // Move a member to a different category (Orang Tua, Anak, Cucu) within their family
  const handleMoveMemberCategory = async (
    member: Member,
    familyKey: string,
    targetCategory: 'parent' | 'child' | 'grandchild'
  ) => {
    try {
      const newRoles = {
        ...familyRoleOverrides,
        [`${familyKey}:${member.id}`]: targetCategory,
        [member.id]: targetCategory,
      };

      // Optimistically update UI
      setFamilyRoleOverrides(newRoles);

      await supabaseAdmin.from(KV).upsert({
        key: 'attendance:custom_family_roles',
        value: newRoles,
        updated_at: new Date().toISOString(),
      });

      // Highlight family and ensure it remains expanded
      setRecentlyEditedFamilyKey(familyKey);
      setTimeout(() => setRecentlyEditedFamilyKey(null), 4000);
      setExpandedFamilies(prev => {
        const next = new Set(prev);
        next.add(familyKey);
        next.add(member.id);
        return next;
      });

      const label = targetCategory === 'parent' ? 'Orang Tua / Pasangan' : targetCategory === 'child' ? 'Anak' : 'Cucu';
      setSaveSuccessNotice(`${member.name} dipindahkan ke kategori ${label}!`);
      setTimeout(() => setSaveSuccessNotice(''), 3000);
    } catch (err) {
      console.error('Failed to move member category:', err);
      alert('Gagal memindahkan kategori anggota keluarga.');
    }
  };

  // Only IR-active members shown by default in attendance
  const irMembers = useMemo(() => members.filter(isIbadahRayaMember), [members]);

  // Include all IR members PLUS any member explicitly referenced in customFamilyLinks or customFamilyCardMembers
  // so no manually arranged family head or member is ever dropped!
  const familyPoolMembers = useMemo(() => {
    const customReferencedIds = new Set<string>(customFamilyCardMembers || []);
    for (const l of customFamilyLinks || []) {
      if (l.id1) customReferencedIds.add(l.id1);
      if (l.id2) customReferencedIds.add(l.id2);
    }
    return members.filter(m => isIbadahRayaMember(m) || customReferencedIds.has(m.id));
  }, [members, customFamilyLinks, customFamilyCardMembers]);

  // Build all family groups from familyPoolMembers + custom links - custom unlinks + role overrides + custom family cards
  const allFamilyGroups = useMemo(
    () => buildAttendanceFamilyGroups(familyPoolMembers, customFamilyLinks, customFamilyUnlinks, familyRoleOverrides, customFamilyCardMembers),
    [familyPoolMembers, customFamilyLinks, customFamilyUnlinks, familyRoleOverrides, customFamilyCardMembers]
  );

  // Set of all member IDs that belong to any family in attendance
  const familyMemberIds = useMemo(() => {
    const ids = new Set<string>();
    for (const group of allFamilyGroups) {
      for (const m of group.allMembers) {
        ids.add(m.id);
      }
    }
    return ids;
  }, [allFamilyGroups]);

  // Filtered members for individual / single attendance
  // By default (single_only), members who are already grouped in a family are automatically excluded so data is never duplicated
  const filtered = useMemo(() => {
    let list = irMembers.filter(m => m.name.toLowerCase().includes(search.toLowerCase()));

    if (singleFilterScope === 'single_only') {
      list = list.filter(m => !familyMemberIds.has(m.id));
    }

    if (filter === 'hadir') list = list.filter(m => present.has(m.id));
    if (filter === 'absen') list = list.filter(m => !present.has(m.id));
    list = [...list].sort((a, b) =>
      sortDir === 'asc' ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name)
    );
    return list;
  }, [irMembers, search, filter, sortDir, present, singleFilterScope, familyMemberIds]);

  const markAll = () => {
    if (!canEdit || isSessionLocked) return;
    isDirtyRef.current = true;
    setIsEditing(true);
    setSaved(false);
    setSaveSuccessNotice('');
    const targetIds = filtered.map(m => m.id);
    targetIds.forEach(id => explicitlyUncheckedRef.current.delete(id));
    setPresent(prev => {
      const next = new Set(prev);
      targetIds.forEach(id => next.add(id));
      return next;
    });
  };

  const clearAll = () => {
    if (!canEdit || isSessionLocked) return;
    isDirtyRef.current = true;
    setIsEditing(true);
    setSaved(false);
    setSaveSuccessNotice('');
    // Mark all currently present filtered items as explicitly unchecked
    filtered.forEach(m => {
      explicitlyUncheckedRef.current.add(m.id);
    });
    setPresent(prev => {
      const next = new Set(prev);
      filtered.forEach(m => next.delete(m.id));
      return next;
    });
  };

  // Filter family groups based on search and hadir/absen status
  const filteredFamilyGroups = useMemo(() => {
    const q = search.trim().toLowerCase();

    return allFamilyGroups
      .map(group => {
        // Search matches if familyName matches, OR any member in the family matches name/nickname
        const matchesSearch = !q || group.familyName.toLowerCase().includes(q) || group.allMembers.some(m => 
          m.name.toLowerCase().includes(q) || (m.nickname && m.nickname.toLowerCase().includes(q))
        );

        if (!matchesSearch) return null;

        // Apply hadir / absen filter:
        // 'hadir': at least 1 member is present
        // 'absen': at least 1 member is absent
        const presentCount = group.allMembers.filter(m => present.has(m.id)).length;
        if (filter === 'hadir' && presentCount === 0) return null;
        if (filter === 'absen' && presentCount === group.allMembers.length) return null;

        return {
          ...group,
          presentCount,
          totalCount: group.allMembers.length,
          allPresent: presentCount === group.allMembers.length,
          nonePresent: presentCount === 0,
        };
      })
      .filter((g): g is NonNullable<typeof g> => g !== null)
      .sort((a, b) => {
        return sortDir === 'asc' 
          ? a.familyName.localeCompare(b.familyName, 'id')
          : b.familyName.localeCompare(a.familyName, 'id');
      });
  }, [allFamilyGroups, search, filter, sortDir, present]);

  // Toggle expand/collapse of a family card
  const toggleFamilyExpand = (familyKey: string, groupMembers?: Member[]) => {
    setExpandedFamilies(prev => {
      const next = new Set(prev);
      const isCurrentlyExpanded = next.has(familyKey) || (groupMembers && groupMembers.some(m => next.has(m.id)));
      if (isCurrentlyExpanded) {
        next.delete(familyKey);
        if (groupMembers) groupMembers.forEach(m => next.delete(m.id));
      } else {
        next.add(familyKey);
        if (groupMembers) groupMembers.forEach(m => next.add(m.id));
      }
      return next;
    });
  };

  // Toggle attendance for all members in a family at once
  const toggleAllFamilyMembers = (groupMembers: Member[]) => {
    if (!canEdit || isSessionLocked) return;
    isDirtyRef.current = true;
    setIsEditing(true);
    setSaved(false);
    setSaveSuccessNotice('');

    const allPresent = groupMembers.every(m => present.has(m.id));
    setPresent(prev => {
      const next = new Set(prev);
      if (allPresent) {
        // Uncheck all
        groupMembers.forEach(m => {
          next.delete(m.id);
          explicitlyUncheckedRef.current.add(m.id);
        });
      } else {
        // Check all
        groupMembers.forEach(m => {
          next.add(m.id);
          explicitlyUncheckedRef.current.delete(m.id);
        });
      }
      return next;
    });
  };

  const handleSave = async (goToReport = false) => {
    if (!canEdit) return;
    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const key = `attendance_session:${sessionId}`;
      
      // Fetch latest server session to perform smart merge
      const { data: latestRow } = await supabaseAdmin.from(KV).select('key, value').eq('key', key).maybeSingle();

      const serverPresentIds: string[] = Array.isArray(latestRow?.value?.presentIds)
        ? latestRow.value.presentIds
        : [];

      // Smart Merge: combine server IDs + current local IDs, minus any intentionally unchecked IDs
      const mergedSet = new Set<string>([...serverPresentIds, ...Array.from(present)]);
      explicitlyUncheckedRef.current.forEach(id => mergedSet.delete(id));
      const presentIdsList = Array.from(mergedSet);

      const session: Session = {
        id: sessionId,
        date,
        serviceType: SERVICE_TYPE,
        sessionSlot,
        sessionLabel,
        presentIds: presentIdsList,
        savedAt: nowIso,
      };

      if (latestRow) {
        await supabaseAdmin.from(KV).update({ value: session }).eq('key', key);
      } else {
        await supabaseAdmin.from(KV).insert({ key, value: session });
      }

      // Automatically store snapshot backup in database for safety and audit
      try {
        const backupKey = `backup:attendance_session:${sessionId}:${nowIso}`;
        await supabaseAdmin.from(KV).insert({
          key: backupKey,
          value: {
            ...session,
            backupReason: 'AUTO_BACKUP_ON_SAVE',
            totalHadir: presentIdsList.length,
          }
        });
      } catch (backupErr) {
        console.warn('Auto backup notice:', backupErr);
      }

      // Optimistically update sessions in parent state so view updates instantly
      setSessions(prev => {
        const filteredList = prev.filter(s => s.id !== sessionId);
        return [...filteredList, session];
      });

      await trackActivity(
        'SAVE_ATTENDANCE',
        'Absensi',
        `Menyimpan absensi ${SERVICE_TYPE} (${sessionLabel}) untuk tanggal ${date} (${presentIdsList.length} jemaat hadir - Smart Merge & Auto Backup)`
      );

      isDirtyRef.current = false;
      explicitlyUncheckedRef.current.clear();
      setPresent(new Set(presentIdsList));
      setSaved(true);

      if (goToReport) {
        // Locked when explicitly saving to report
        setIsEditing(false);
        if (onLockSession) {
          onLockSession();
        }
        setSaveSuccessNotice(`Absensi ${formatDateLabel(date)} (${sessionLabel}) berhasil disimpan & di-backup! (${presentIdsList.length} orang hadir - Terkunci)`);
      } else {
        // Keep session open for editing so admin doesn't have to keep going back to Laporan
        setIsEditing(true);
        setSaveSuccessNotice(`Perubahan absensi ${sessionLabel} (${presentIdsList.length} hadir) berhasil disimpan! Sesi tetap terbuka untuk diedit.`);
      }

      setTimeout(() => setSaveSuccessNotice(''), 4000);
      onSessionSaved();

      if (goToReport && onGoToReport) {
        onGoToReport();
      }
    } catch (err: any) {
      alert(`Gagal menyimpan absensi: ${err.message || 'Terjadi kesalahan'}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSwitchSlot = async (targetSlot: WorshipSessionSlot) => {
    if (targetSlot === sessionSlot) return;
    if (canEdit && !isSessionLocked && isDirtyRef.current) {
      const targetLabel = targetSlot === 'pagi' ? 'Sesi Pagi' : 'Sesi Sore';
      const saveFirst = window.confirm(
        `Perubahan di ${sessionLabel} (${present.size} hadir) belum disimpan.\n\nKlik OK untuk SIMPAN dulu sebelum pindah ke ${targetLabel}, atau Batal untuk tetap di ${sessionLabel}.`
      );
      if (!saveFirst) return;
      await handleSave(false);
    }
    setSessionSlot(targetSlot);
  };

  const handleReset = async () => {
    if (!canEdit) return;
    const confirmMsg = `Reset & hapus data absensi ${sessionLabel} untuk tanggal ${date}?\nSemua centang kehadiran pada ${sessionLabel} tanggal ini akan dibersihkan (sesi lainnya tidak ikut terhapus).`;
    if (!window.confirm(confirmMsg)) return;

    setResetting(true);
    try {
      const key = `attendance_session:${sessionId}`;
      await supabaseAdmin.from(KV).delete().eq('key', key);

      await trackActivity(
        'RESET_ATTENDANCE',
        'Absensi',
        `Mereset dan menghapus data absensi ${SERVICE_TYPE} (${sessionLabel}) tanggal ${date}`
      );

      setSessions(prev => prev.filter(s => s.id !== sessionId));
      setPresent(new Set());
      setSaved(false);
      setIsEditing(true);
      if (onLockSession) {
        onLockSession();
      }
      setSaveSuccessNotice(`Data absensi ${sessionLabel} tanggal ini telah direset.`);
      setTimeout(() => setSaveSuccessNotice(''), 3000);
      onSessionSaved();
    } catch (err: any) {
      alert(`Gagal mereset absensi: ${err.message || 'Terjadi kesalahan'}`);
    } finally {
      setResetting(false);
    }
  };

  const presentCount = present.size;
  const absentCount = irMembers.length - presentCount;
  const todayStr = fmt(new Date());
  const pagiDisplayCount = sessionSlot === 'pagi' ? presentCount : (pagiSession?.presentIds?.length ?? 0);
  const soreDisplayCount = sessionSlot === 'sore' ? presentCount : (soreSession?.presentIds?.length ?? 0);
  const bothSessionsCount = Array.from(present).filter(id => otherPresentSet.has(id)).length;
  const totalDayAttendance = pagiDisplayCount + soreDisplayCount;

  return (
    <div className="space-y-4">
      {/* Controls row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="w-full sm:w-auto flex flex-col sm:flex-row sm:items-end gap-3">
          <div>
            <label className="text-xs text-gray-500 font-medium block mb-1">Tanggal Absensi</label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCalendarOpen(true)}
                className="flex-1 sm:flex-none flex items-center justify-center gap-2.5 px-4 py-2.5 min-h-[44px] bg-white border border-gray-200 hover:border-blue-500 hover:bg-blue-50/20 active:scale-[0.98] rounded-xl text-sm font-semibold text-gray-800 transition-all shadow-xs cursor-pointer group"
                title="Buka Kalender Kehadiran & Sesi"
              >
                <CalendarIcon size={16} className="text-blue-600 group-hover:scale-110 transition-transform shrink-0" />
                <span className="truncate">{formatDateLabel(date)}</span>
              </button>
              <button
                type="button"
                onClick={() => setDate(todayStr)}
                className={`text-xs px-3.5 py-2.5 min-h-[44px] rounded-xl border transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center ${
                  date === todayStr ? 'bg-blue-50 border-blue-200 text-blue-700 font-bold' : 'border-gray-200 hover:bg-gray-50 text-gray-600 font-medium'
                }`}
              >
                Hari Ini
              </button>
            </div>
          </div>

          {/* Sesi Ibadah Switcher: Pagi vs Sore */}
          <div>
            <label className="text-xs text-gray-500 font-medium block mb-1">Sesi Ibadah (Pagi / Sore)</label>
            <div className="flex bg-gray-100 rounded-xl p-1 gap-1 min-h-[44px] items-center shadow-2xs">
              <button
                type="button"
                onClick={() => handleSwitchSlot('pagi')}
                className={`flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  sessionSlot === 'pagi'
                    ? 'bg-amber-500 text-white shadow-sm'
                    : 'text-gray-600 hover:text-gray-900 hover:bg-white/60'
                }`}
              >
                <Sun size={14} className={sessionSlot === 'pagi' ? 'text-white' : 'text-amber-500'} />
                <span>Sesi Pagi</span>
                {(pagiSession || sessionSlot === 'pagi') && (
                  <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-extrabold ${
                    sessionSlot === 'pagi'
                      ? 'bg-white/25 text-white'
                      : 'bg-amber-100 text-amber-800'
                  }`}>
                    {pagiDisplayCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleSwitchSlot('sore')}
                className={`flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  sessionSlot === 'sore'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-gray-600 hover:text-gray-900 hover:bg-white/60'
                }`}
              >
                <Moon size={14} className={sessionSlot === 'sore' ? 'text-white' : 'text-indigo-500'} />
                <span>Sesi Sore</span>
                {(soreSession || sessionSlot === 'sore') && (
                  <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-extrabold ${
                    sessionSlot === 'sore'
                      ? 'bg-white/25 text-white'
                      : 'bg-indigo-100 text-indigo-800'
                  }`}>
                    {soreDisplayCount}
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap sm:justify-end w-full sm:w-auto">
          {/* Status badge when saved / locked / unlocked */}
          {existingSession && (
            <div className="flex items-center gap-1.5 flex-wrap w-full sm:w-auto">
              {isSessionLocked ? (
                <>
                  <span className="text-xs bg-slate-100 text-slate-700 border border-slate-300 px-3 py-2 min-h-[40px] rounded-xl font-medium inline-flex items-center gap-1.5 shadow-2xs">
                    <Lock size={14} className="text-slate-600 shrink-0" />
                    <span>Terkunci ({existingSession.presentIds?.length || 0} hadir)</span>
                  </span>

                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        if (onUnlockSession) onUnlockSession(sessionId);
                        setIsEditing(true);
                      }}
                      className="text-xs px-3 py-2 min-h-[40px] text-blue-700 hover:text-blue-800 bg-blue-50 hover:bg-blue-100 active:scale-[0.98] rounded-xl transition-all cursor-pointer border border-blue-200 font-bold inline-flex items-center gap-1.5 shadow-2xs"
                      title="Buka kunci absensi tanggal ini agar bisa diedit langsung"
                    >
                      <Unlock size={14} className="text-blue-600" />
                      <span>Buka Kunci / Edit</span>
                    </button>
                  )}
                </>
              ) : (
                <>
                  <span className="text-xs bg-amber-50 text-amber-800 border border-amber-300 px-3 py-2 min-h-[40px] rounded-xl font-bold inline-flex items-center gap-1.5 animate-pulse shadow-2xs">
                    <Unlock size={14} className="text-amber-600 shrink-0" />
                    <span>Mode Edit Terbuka ({existingSession.presentIds?.length || 0} hadir)</span>
                  </span>

                  <button
                    type="button"
                    onClick={() => {
                      setPresent(new Set(existingSession.presentIds || []));
                      setIsEditing(false);
                      setSaved(true);
                      if (onLockSession) {
                        onLockSession();
                      }
                    }}
                    className="text-xs px-3 py-2 min-h-[40px] text-gray-700 hover:text-gray-900 bg-white hover:bg-gray-100 active:scale-[0.98] rounded-xl transition-all cursor-pointer border border-gray-200 font-semibold inline-flex items-center gap-1 shadow-2xs"
                    title="Batalkan perubahan dan kunci kembali sesi ini"
                  >
                    <Lock size={12} />
                    <span>Kunci Kembali</span>
                  </button>
                </>
              )}
            </div>
          )}

          {!isSessionLocked && (saved || existingSession || present.size > 0) && canEdit && (
            <button
              type="button"
              onClick={handleReset}
              disabled={resetting || saving}
              className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-xl text-xs font-semibold transition-all active:scale-[0.98] border border-red-200 bg-red-50 text-red-600 hover:bg-red-100 shadow-xs cursor-pointer disabled:opacity-50"
              title="Reset dan hapus data absensi tanggal ini"
            >
              {resetting ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
              <span>{resetting ? 'Mereset...' : 'Reset'}</span>
            </button>
          )}

          {canEdit && !isSessionLocked && (
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <button
                onClick={() => handleSave(false)}
                disabled={saving || resetting}
                className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-xl text-sm font-semibold transition-all active:scale-[0.98] shadow-sm cursor-pointer bg-blue-700 text-white hover:bg-blue-800 ring-2 ring-blue-300 disabled:opacity-50"
              >
                {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                <span>{saving ? 'Menyimpan...' : existingSession ? 'Simpan Revisi' : 'Simpan Absensi'}</span>
              </button>

              <button
                onClick={() => handleSave(true)}
                disabled={saving || resetting}
                className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-xl text-xs sm:text-sm font-semibold transition-all active:scale-[0.98] border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 shadow-xs cursor-pointer disabled:opacity-50"
                title="Simpan absensi hari ini dan langsung buka halaman Laporan"
              >
                <BarChart3 size={15} />
                <span>Simpan ke Laporan</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Success banner if any */}
      {saveSuccessNotice && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-between animate-in fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="text-emerald-600" />
            <span>{saveSuccessNotice}</span>
          </div>
          <button onClick={() => setSaveSuccessNotice('')} className="text-emerald-600 hover:text-emerald-800">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 text-center">
          <div className="text-2xl font-bold text-emerald-700">{presentCount}</div>
          <div className="text-xs text-emerald-600 mt-1">Hadir ({sessionLabel})</div>
        </div>
        <div className="bg-red-50 border border-red-200 rounded-2xl p-4 text-center">
          <div className="text-2xl font-bold text-red-600">{absentCount}</div>
          <div className="text-xs text-red-500 mt-1">Absen ({sessionLabel})</div>
        </div>
        <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 text-center">
          <div className="text-2xl font-bold text-blue-700">{irMembers.length}</div>
          <div className="text-xs text-blue-600 mt-1">Total Jemaat IR</div>
        </div>
      </div>

      {/* Ringkasan Gabungan Pagi & Sore Hari Ini */}
      {(pagiSession || soreSession || totalDayAttendance > 0) && (
        <div className="bg-gradient-to-r from-amber-50/80 via-white to-indigo-50/80 border border-slate-200 rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-slate-700">Ringkasan {formatDateLabel(date)}:</span>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100/80 text-amber-900 font-semibold border border-amber-200">
              <Sun size={12} className="text-amber-600" />
              Pagi: {pagiDisplayCount}
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-100/80 text-indigo-900 font-semibold border border-indigo-200">
              <Moon size={12} className="text-indigo-600" />
              Sore: {soreDisplayCount}
            </span>
            {bothSessionsCount > 0 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold border border-emerald-200">
                Hadir Pagi &amp; Sore (2x): {bothSessionsCount} jemaat
              </span>
            )}
          </div>
          <div className="font-bold text-slate-800">
            Total Kehadiran: <span className="text-blue-700">{totalDayAttendance}</span> kali hadir
          </div>
        </div>
      )}

      {/* Search + Mode Switcher + Sort + Filter */}
      <div className="flex flex-wrap gap-2 items-center justify-between">
        {/* View Mode Toggle: Per Jemaat (Single) vs Per Keluarga */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex bg-gray-100 rounded-xl p-1 shadow-2xs">
            <button
              type="button"
              onClick={() => setViewMode('individual')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                viewMode === 'individual'
                  ? 'bg-white text-blue-700 shadow-sm'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <User size={14} />
              <span>Per Jemaat (Single)</span>
              <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-blue-50 text-blue-700 font-bold ml-0.5">
                {members.filter(m => !familyMemberIds.has(m.id)).length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('family')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                viewMode === 'family'
                  ? 'bg-purple-600 text-white shadow-sm'
                  : 'text-gray-600 hover:text-purple-700'
              }`}
            >
              <Home size={14} />
              <span>Per Keluarga</span>
              <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-purple-100 text-purple-700 font-bold ml-0.5">
                {allFamilyGroups.length}
              </span>
            </button>
          </div>

          {canEdit && !isSessionLocked && (
            <button
              type="button"
              onClick={() => {
                setIsCreatingFamilyCard(true);
                setCreateFamilyCardSearch('');
              }}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 rounded-xl font-bold cursor-pointer transition-all shadow-2xs active:scale-95"
              title="Buat kartu keluarga baru dari jemaat yang masih sendiri agar bisa ditambahkan istri dan anak"
            >
              <UserPlus size={13} className="text-purple-600" />
              <span>+ Buat Keluarga Baru</span>
            </button>
          )}
        </div>

        {/* Action buttons if not locked */}
        {canEdit && !isSessionLocked && (
          <div className="flex items-center gap-2 ml-auto flex-wrap">
            {/* AI Face Recognition Camera Scanner Trigger */}
            <button
              type="button"
              onClick={() => setShowFaceScanner(true)}
              className="flex items-center gap-1.5 text-xs px-3.5 py-1.5 border border-purple-300 text-purple-700 bg-purple-50/80 hover:bg-purple-100 active:scale-[0.98] rounded-xl cursor-pointer font-bold shadow-2xs transition-all group"
              title="Buka kamera webcam / tablet untuk memindai wajah jemaat secara otomatis"
            >
              <Camera size={14} className="text-purple-600 group-hover:scale-110 transition-transform" />
              <span>Scan Wajah AI</span>
              <span className="text-[10px] bg-purple-200 text-purple-900 px-1.5 py-0.2 rounded-full font-extrabold ml-0.5">
                Fast
              </span>
            </button>

            <button onClick={clearAll} className="flex items-center gap-1.5 text-xs px-3 py-1.5 border border-gray-200 text-gray-600 rounded-xl hover:bg-gray-50 active:scale-[0.98] bg-white cursor-pointer font-semibold shadow-2xs">
              <Square size={13} /> Clear
            </button>
            <button
              onClick={() => setIsManualAddOpen(true)}
              className="flex items-center gap-1.5 text-xs px-3 py-1.5 border border-blue-200 text-blue-700 rounded-xl hover:bg-blue-50 active:scale-[0.98] bg-white cursor-pointer font-semibold shadow-2xs"
              title="Tambah jemaat visitor / tidak aktif ke sesi ini"
            >
              <UserPlus size={13} /> + Tambah Jemaat
            </button>
          </div>
        )}
      </div>

      {/* Search & Status Filters */}
      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative flex-1 min-w-[200px]">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={viewMode === 'family' ? 'Cari nama keluarga atau anggota keluarga...' : 'Cari nama jemaat...'}
            className="w-full pl-9 pr-4 py-2.5 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white shadow-2xs"
          />
        </div>
        <button
          onClick={() => setSortDir(d => d === 'asc' ? 'desc' : 'asc')}
          className="flex items-center gap-1.5 border border-gray-200 rounded-xl px-3 py-2.5 min-h-[40px] text-sm text-gray-600 hover:bg-gray-50 active:scale-[0.98] bg-white cursor-pointer shadow-2xs"
        >
          {sortDir === 'asc' ? <SortAsc size={16} /> : <SortDesc size={16} />}
          {sortDir === 'asc' ? 'Asc' : 'Desc'}
        </button>
        {(['all', 'hadir', 'absen'] as const).map(f => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`px-3.5 py-2.5 min-h-[40px] rounded-xl text-xs font-semibold border transition-all active:scale-[0.98] cursor-pointer shadow-2xs ${
              filter === f
                ? 'bg-blue-700 text-white border-blue-700'
                : 'border-gray-200 text-gray-600 hover:bg-gray-50 bg-white'
            }`}
          >
            {f === 'all' ? 'Semua' : f === 'hadir' ? 'Hadir' : 'Absen'}
          </button>
        ))}
      </div>

      {/* Main Checklist View: Individual vs Family */}
      {viewMode === 'individual' ? (
        /* ─── Individual / Single Checklist ─── */
        <div className="bg-white border border-gray-100 rounded-2xl overflow-hidden shadow-sm">
          {/* Header indicator for Single view */}
          <div className="px-5 py-3 bg-gray-50/70 border-b border-gray-100 flex items-center justify-between flex-wrap gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-bold text-gray-800">
                {singleFilterScope === 'single_only' ? 'Daftar Jemaat Single / Belum Berkeluarga' : 'Seluruh Jemaat'}
              </span>
              <span className="text-gray-400">({filtered.length} jemaat)</span>
            </div>
            <div className="flex items-center gap-1 bg-gray-200/60 p-0.5 rounded-lg text-[11px]">
              <button
                type="button"
                onClick={() => setSingleFilterScope('single_only')}
                className={`px-2.5 py-1 rounded-md font-semibold transition-all cursor-pointer ${
                  singleFilterScope === 'single_only'
                    ? 'bg-white text-blue-700 shadow-2xs font-bold'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
                title="Hanya tampilkan jemaat yang belum masuk ke grup keluarga mana pun"
              >
                Hanya Single ({irMembers.filter(m => !familyMemberIds.has(m.id)).length})
              </button>
              <button
                type="button"
                onClick={() => setSingleFilterScope('all')}
                className={`px-2.5 py-1 rounded-md font-semibold transition-all cursor-pointer ${
                  singleFilterScope === 'all'
                    ? 'bg-white text-gray-900 shadow-2xs font-bold'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
                title="Tampilkan semua jemaat gereja"
              >
                Semua ({irMembers.length})
              </button>
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="py-12 text-center text-gray-400 text-sm">
              {singleFilterScope === 'single_only'
                ? 'Semua jemaat sudah terdaftar di dalam grup keluarga.'
                : 'Tidak ada jemaat ditemukan'}
            </div>
          ) : (
            filtered.map((m, i) => {
              const isPresent = present.has(m.id);
              return (
                <div
                  key={m.id}
                  onClick={() => !isSessionLocked && toggle(m.id)}
                  className={`flex items-center gap-4 px-5 py-4 transition-colors select-none ${
                    isSessionLocked ? 'cursor-default opacity-90' : 'cursor-pointer'
                  } ${i > 0 ? 'border-t border-gray-50' : ''} ${isPresent ? 'bg-emerald-50/60 hover:bg-emerald-50' : isSessionLocked ? '' : 'hover:bg-gray-50'}`}
                >
                  <Avatar name={m.name} photoUrl={m.photoUrl} present={isPresent} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold text-gray-900 truncate">{m.name}</p>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedMemberForInfo(m);
                        }}
                        className="p-1 rounded-full text-gray-400 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                        title="Lihat detail singkat jemaat"
                      >
                        <Info size={15} />
                      </button>
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${STATUS_STYLE[m.status || 'active'] || STATUS_STYLE.active}`}>
                        {STATUS_LABEL[m.status || 'active'] || m.status || 'Aktif'}
                      </span>
                      {m.pksName && (
                        <span className="text-[10px] bg-purple-50 text-purple-700 px-2 py-0.5 rounded-full font-medium border border-purple-100">
                          PKS: {m.pksName}
                        </span>
                      )}
                      {otherPresentSet.has(m.id) && (
                        <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${
                          sessionSlot === 'sore'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                        }`}>
                          ✓ Hadir {otherSessionLabel}
                        </span>
                      )}
                    </div>
                    <p className={`text-sm mt-0.5 ${isPresent ? 'text-emerald-600' : 'text-gray-400'}`}>
                      {isPresent
                        ? otherPresentSet.has(m.id)
                          ? `Hadir (${sessionLabel} & ${otherSessionLabel}) ✓`
                          : `Hadir (${sessionLabel}) ✓`
                        : 'Belum hadir'}
                    </p>
                  </div>
                  {isPresent ? (
                    <CheckCircle2 size={26} className="text-emerald-500 flex-shrink-0" />
                  ) : (
                    <Circle size={26} className="text-gray-300 flex-shrink-0" />
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : (
        /* ─── Family View Checklist ─── */
        <div className="space-y-3">
          {filteredFamilyGroups.length === 0 ? (
            <div className="bg-white py-12 text-center text-gray-400 text-sm rounded-2xl border border-gray-100">
              Tidak ada data keluarga yang sesuai dengan pencarian atau filter ini.
            </div>
          ) : (
            filteredFamilyGroups.map(group => {
              const isExpanded = expandedFamilies.has(group.key) || group.allMembers.some(m => expandedFamilies.has(m.id));
              const isRecentlyEdited = recentlyEditedFamilyKey === group.key || group.allMembers.some(m => m.id === recentlyEditedFamilyKey);
              const isFamilyUnlocked = isSuperAdmin && unlockedFamilyKeys.has(group.key);
              const presentCount = group.presentCount;
              const totalCount = group.totalCount;
              const allPresent = group.allPresent;
              const nonePresent = group.nonePresent;

              return (
                <div
                  id={`family-card-${group.key}`}
                  data-family-key={group.key}
                  data-member-ids={group.allMembers.map(m => m.id).join(',')}
                  key={group.key}
                  className={`bg-white rounded-2xl border transition-all overflow-hidden ${
                    isRecentlyEdited
                      ? 'border-blue-500 ring-2 ring-blue-300 shadow-md'
                      : 'border-gray-100 shadow-sm'
                  }`}
                >
                  {/* Family Header Card */}
                  <div
                    onClick={() => toggleFamilyExpand(group.key, group.allMembers)}
                    className="p-3.5 sm:px-5 sm:py-4 cursor-pointer hover:bg-gray-50/80 select-none transition-colors border-b border-gray-100"
                  >
                    <div className="flex items-start sm:items-center gap-2.5 sm:gap-3">
                      <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-purple-50 border border-purple-200 flex items-center justify-center flex-shrink-0 text-purple-700 mt-0.5 sm:mt-0">
                        <Home size={18} />
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                          <p className="font-bold text-gray-900 text-sm sm:text-base leading-snug">{group.familyName}</p>
                          {isRecentlyEdited && (
                            <span className="text-[10px] bg-blue-100 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-full font-bold animate-pulse">
                              Baru Diedit
                            </span>
                          )}
                          <span className={`text-[10px] sm:text-[11px] px-2 py-0.5 rounded-full font-semibold border shrink-0 ${
                            allPresent 
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200' 
                              : nonePresent 
                              ? 'bg-gray-100 text-gray-600 border-gray-200' 
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}>
                            {presentCount}/{totalCount} Hadir
                          </span>
                        </div>
                        <p className="text-xs text-gray-500 mt-1 truncate">
                          Anggota: {group.allMembers.map(m => m.name).join(', ')}
                        </p>
                      </div>

                      {/* On desktop (sm+): Action buttons on the right side */}
                      {!isSessionLocked && canEdit && (
                        <div className="hidden sm:flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          {/* Super Admin Family Structure Lock Toggle */}
                          {isSuperAdmin ? (
                            <button
                              type="button"
                              onClick={() => toggleFamilyLock(group.key)}
                              className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border transition-all active:scale-95 cursor-pointer flex items-center gap-1 ${
                                isFamilyUnlocked
                                  ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                              }`}
                              title={isFamilyUnlocked ? 'Kunci struktur keluarga ini agar tidak berubah' : 'Buka kunci (khusus Super Admin) untuk mengedit anggota keluarga ini'}
                            >
                              {isFamilyUnlocked ? <Unlock size={13} className="text-amber-600" /> : <Lock size={13} className="text-slate-500" />}
                              <span>{isFamilyUnlocked ? 'Kunci Kembali' : 'Terkunci'}</span>
                            </button>
                          ) : (
                            <span
                              className="px-2 py-1 rounded-xl text-[10px] font-semibold bg-slate-50 text-slate-400 border border-slate-200 flex items-center gap-1"
                              title="Struktur keluarga dikunci oleh Super Admin"
                            >
                              <Lock size={11} />
                              <span>Terkunci</span>
                            </span>
                          )}

                          {isFamilyUnlocked && (
                            <button
                              type="button"
                              onClick={() => {
                                setLinkTargetFamily(group);
                                setLinkMemberSearch('');
                                setIsLinkingMember(true);
                              }}
                              className="px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-gray-50 text-gray-700 hover:bg-gray-100 hover:text-blue-700 border border-gray-200 transition-all active:scale-95 cursor-pointer flex items-center gap-1"
                              title="Tambah anggota jemaat ke keluarga ini dari data jemaat"
                            >
                              <UserPlus size={13} className="text-blue-600" />
                              <span>Tambah Anggota</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              toggleAllFamilyMembers(group.allMembers);
                            }}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all active:scale-95 cursor-pointer flex items-center gap-1.5 ${
                              allPresent
                                ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                                : 'bg-purple-50 text-purple-700 hover:bg-purple-100 border border-purple-200'
                            }`}
                            title={allPresent ? 'Batal Hadirkan Seluruh Keluarga' : 'Hadirkan Seluruh Anggota Keluarga'}
                          >
                            <UserCheck size={14} />
                            <span>{allPresent ? 'Semua Hadir ✓' : 'Absenkan Sekeluarga'}</span>
                          </button>

                          {isFamilyUnlocked && (
                            <button
                              type="button"
                              onClick={() => handleDeleteFamilyCard(group)}
                              className="p-1.5 rounded-xl text-gray-300 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                              title={`Hapus Kartu Keluarga "${group.familyName}"`}
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </div>
                      )}

                      <div className="text-gray-400 p-1 shrink-0 mt-0.5 sm:mt-0">
                        {isExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                      </div>
                    </div>

                    {/* On mobile (< sm): Action buttons rendered cleanly BELOW title in full-width row */}
                    {!isSessionLocked && canEdit && (
                      <div className="flex sm:hidden items-center gap-2 mt-2.5 pt-2.5 border-t border-gray-100" onClick={(e) => e.stopPropagation()}>
                        {isSuperAdmin ? (
                          <button
                            type="button"
                            onClick={() => toggleFamilyLock(group.key)}
                            className={`py-1.5 px-2.5 rounded-xl text-xs font-bold border active:scale-95 flex items-center justify-center gap-1 shadow-2xs ${
                              isFamilyUnlocked
                                ? 'bg-amber-50 text-amber-800 border-amber-300'
                                : 'bg-slate-50 text-slate-600 border-slate-200'
                            }`}
                          >
                            {isFamilyUnlocked ? <Unlock size={13} /> : <Lock size={13} />}
                            <span>{isFamilyUnlocked ? 'Kunci' : 'Buka'}</span>
                          </button>
                        ) : (
                          <span className="py-1.5 px-2 rounded-xl text-[10px] font-semibold bg-slate-50 text-slate-400 border border-slate-200 flex items-center gap-1">
                            <Lock size={11} />
                          </span>
                        )}

                        {isFamilyUnlocked && (
                          <button
                            type="button"
                            onClick={() => {
                              setLinkTargetFamily(group);
                              setLinkMemberSearch('');
                              setIsLinkingMember(true);
                            }}
                            className="flex-1 py-1.5 px-2.5 rounded-xl text-xs font-bold bg-blue-50 text-blue-700 active:scale-95 border border-blue-200 flex items-center justify-center gap-1.5 shadow-2xs"
                          >
                            <UserPlus size={13} />
                            <span>+ Tambah</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            toggleAllFamilyMembers(group.allMembers);
                          }}
                          className={`flex-1 py-1.5 px-2.5 rounded-xl text-xs font-bold transition-all active:scale-95 flex items-center justify-center gap-1.5 border shadow-2xs ${
                            allPresent
                              ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                              : 'bg-purple-50 text-purple-700 border-purple-200'
                          }`}
                        >
                          <UserCheck size={13} />
                          <span>{allPresent ? 'Semua Hadir ✓' : 'Absenkan'}</span>
                        </button>

                        {isFamilyUnlocked && (
                          <button
                            type="button"
                            onClick={() => handleDeleteFamilyCard(group)}
                            className="py-1.5 px-2.5 rounded-xl text-xs font-bold text-red-600 hover:bg-red-50 border border-red-200 active:scale-95 transition-all shadow-2xs"
                            title="Hapus Kartu Keluarga"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Expanded Family Members List with Checkboxes & Drag/Drop */}
                  {isExpanded && (() => {
                    const allowEdit = !isSessionLocked && canEdit && isFamilyUnlocked;

                    const renderMemberRow = (m: Member, currentCat: 'parent' | 'child' | 'grandchild' | 'other') => {
                      const isPresent = present.has(m.id);
                      const isBeingDragged = draggingMember?.member.id === m.id;

                      return (
                        <div
                          key={m.id}
                          draggable={allowEdit}
                          onDragStart={(e) => {
                            if (!allowEdit) return;
                            e.dataTransfer.setData('text/plain', m.id);
                            e.dataTransfer.effectAllowed = 'move';
                            setDraggingMember({
                              member: m,
                              familyKey: group.key,
                              currentCategory: currentCat === 'other' ? 'child' : currentCat
                            });
                          }}
                          onDragEnd={() => {
                            setDraggingMember(null);
                            setDragOverZone(null);
                          }}
                          onClick={() => !isSessionLocked && toggle(m.id)}
                          className={`flex items-center gap-2.5 px-3.5 py-2.5 bg-white rounded-xl border transition-all select-none ${
                            isSessionLocked
                              ? 'cursor-default opacity-90'
                              : allowEdit
                              ? 'cursor-pointer hover:border-blue-300'
                              : 'cursor-default'
                          } ${
                            isBeingDragged ? 'opacity-30 border-dashed border-blue-400 bg-blue-50/30 scale-[0.98]' : ''
                          } ${
                            isPresent ? 'border-emerald-300 bg-emerald-50/40' : 'border-gray-200'
                          }`}
                        >
                          {/* Drag handle */}
                          {allowEdit && (
                            <div
                              className="text-gray-300 hover:text-gray-500 cursor-grab active:cursor-grabbing p-0.5 shrink-0"
                              title="Tarik (drag) untuk memindahkan ke kategori Orang Tua, Anak, atau Cucu"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <GripVertical size={15} />
                            </div>
                          )}

                          <Avatar name={m.name} photoUrl={m.photoUrl} present={isPresent} />

                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="font-semibold text-gray-900 text-sm truncate">{m.name}</p>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedMemberForInfo(m);
                                }}
                                className="p-1 rounded-full text-gray-400 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                                title="Lihat detail jemaat"
                              >
                                <Info size={13} />
                              </button>
                              <span className={`text-[9px] px-1.5 py-0.2 rounded-full font-bold border ${STATUS_STYLE[m.status || 'active'] || STATUS_STYLE.active}`}>
                                {STATUS_LABEL[m.status || 'active'] || m.status || 'Aktif'}
                              </span>
                              {otherPresentSet.has(m.id) && (
                                <span className={`text-[9px] px-1.5 py-0.2 rounded-full font-bold border ${
                                  sessionSlot === 'sore'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                }`}>
                                  ✓ {otherSessionLabel}
                                </span>
                              )}
                            </div>
                            <p className={`text-xs mt-0.5 ${isPresent ? 'text-emerald-600 font-medium' : 'text-gray-400'}`}>
                              {isPresent
                                ? otherPresentSet.has(m.id)
                                  ? `Hadir (${sessionLabel} & ${otherSessionLabel}) ✓`
                                  : `Hadir (${sessionLabel}) ✓`
                                : 'Belum hadir'}
                            </p>
                          </div>

                          {/* Quick Category Switcher & Remove */}
                          {allowEdit && (
                            <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                              <div className="relative group/cat">
                                <button
                                  type="button"
                                  className="p-1.5 rounded-lg text-gray-400 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                                  title="Pindahkan ke kategori lain (Orang Tua, Anak, Cucu)"
                                >
                                  <ArrowRightLeft size={13} />
                                </button>
                                <div className="absolute right-0 top-full mt-1 hidden group-hover/cat:flex flex-col bg-white border border-gray-200 shadow-xl rounded-xl py-1 z-40 min-w-[130px] animate-in fade-in">
                                  <span className="px-2.5 py-1 text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                                    Pindah ke:
                                  </span>
                                  {currentCat !== 'parent' && (
                                    <button
                                      type="button"
                                      onClick={() => handleMoveMemberCategory(m, group.key, 'parent')}
                                      className="px-2.5 py-1.5 text-left text-xs font-semibold text-gray-700 hover:bg-blue-50 hover:text-blue-700 transition-colors cursor-pointer"
                                    >
                                      Orang Tua
                                    </button>
                                  )}
                                  {currentCat !== 'child' && (
                                    <button
                                      type="button"
                                      onClick={() => handleMoveMemberCategory(m, group.key, 'child')}
                                      className="px-2.5 py-1.5 text-left text-xs font-semibold text-gray-700 hover:bg-blue-50 hover:text-blue-700 transition-colors cursor-pointer"
                                    >
                                      Anak
                                    </button>
                                  )}
                                  {currentCat !== 'grandchild' && (
                                    <button
                                      type="button"
                                      onClick={() => handleMoveMemberCategory(m, group.key, 'grandchild')}
                                      className="px-2.5 py-1.5 text-left text-xs font-semibold text-gray-700 hover:bg-blue-50 hover:text-blue-700 transition-colors cursor-pointer"
                                    >
                                      Cucu
                                    </button>
                                  )}
                                </div>
                              </div>

                              <button
                                type="button"
                                onClick={() => handleRemoveMemberFromFamily(m, group)}
                                className="p-1.5 rounded-lg text-gray-300 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                                title={`Keluarkan ${m.name} dari keluarga ini`}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          )}

                          {isPresent ? (
                            <CheckCircle2 size={22} className="text-emerald-500 flex-shrink-0" />
                          ) : (
                            <Circle size={22} className="text-gray-300 flex-shrink-0" />
                          )}
                        </div>
                      );
                    };

                    const isParentOver = dragOverZone === `${group.key}:parent`;
                    const isChildOver = dragOverZone === `${group.key}:child`;
                    const isGrandchildOver = dragOverZone === `${group.key}:grandchild`;

                    return (
                      <div className="bg-gray-50/50 p-3 sm:p-4 space-y-3">
                        {/* Orang Tua / Pasangan Section Dropzone */}
                        <div
                          onDragOver={(e) => {
                            if (allowEdit && draggingMember && draggingMember.familyKey === group.key && draggingMember.currentCategory !== 'parent') {
                              e.preventDefault();
                              e.dataTransfer.dropEffect = 'move';
                              if (!isParentOver) setDragOverZone(`${group.key}:parent`);
                            }
                          }}
                          onDragLeave={(e) => {
                            if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                            if (isParentOver) setDragOverZone(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            setDragOverZone(null);
                            if (draggingMember && draggingMember.familyKey === group.key && draggingMember.currentCategory !== 'parent') {
                              handleMoveMemberCategory(draggingMember.member, group.key, 'parent');
                              setDraggingMember(null);
                            }
                          }}
                          className={`rounded-2xl transition-all p-2 ${
                            isParentOver ? 'bg-blue-50/80 border-2 border-dashed border-blue-400 ring-2 ring-blue-200' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between px-2 mb-1.5">
                            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                              Orang Tua / Pasangan ({group.parents.length})
                            </p>
                            {allowEdit && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setLinkTargetFamily(group);
                                  setLinkTargetCategory('parent');
                                  setLinkMemberSearch('');
                                  setIsLinkingMember(true);
                                }}
                                className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 hover:bg-blue-50 px-2 py-0.5 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                                title="Tambah Orang Tua / Pasangan ke keluarga ini"
                              >
                                <UserPlus size={12} />
                                <span>+ Orang Tua</span>
                              </button>
                            )}
                          </div>
                          {isParentOver && (
                            <div className="pointer-events-none py-1.5 px-3 mb-2 rounded-xl bg-blue-100 text-blue-800 text-xs font-bold text-center border border-blue-200 flex items-center justify-center gap-1.5 shadow-2xs">
                              <ArrowRightLeft size={13} />
                              <span>Lepaskan di sini untuk pindahkan ke Orang Tua / Pasangan</span>
                            </div>
                          )}
                          {group.parents.length === 0 ? (
                            <div className={`text-xs text-center py-3 rounded-xl border border-dashed transition-all ${
                              isParentOver ? 'border-blue-400 bg-blue-100/70 text-blue-800 font-bold' : 'border-gray-200 bg-white text-gray-400 italic'
                            }`}>
                              {isParentOver ? 'Lepaskan di sini' : 'Belum ada orang tua yang terdaftar (bisa drag ke sini)'}
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              {group.parents.map(m => renderMemberRow(m, 'parent'))}
                            </div>
                          )}
                        </div>

                        {/* Anak-anak Section Dropzone */}
                        <div
                          onDragOver={(e) => {
                            if (allowEdit && draggingMember && draggingMember.familyKey === group.key && draggingMember.currentCategory !== 'child') {
                              e.preventDefault();
                              e.dataTransfer.dropEffect = 'move';
                              if (!isChildOver) setDragOverZone(`${group.key}:child`);
                            }
                          }}
                          onDragLeave={(e) => {
                            if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                            if (isChildOver) setDragOverZone(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            setDragOverZone(null);
                            if (draggingMember && draggingMember.familyKey === group.key && draggingMember.currentCategory !== 'child') {
                              handleMoveMemberCategory(draggingMember.member, group.key, 'child');
                              setDraggingMember(null);
                            }
                          }}
                          className={`rounded-2xl transition-all p-2 ${
                            isChildOver ? 'bg-blue-50/80 border-2 border-dashed border-blue-400 ring-2 ring-blue-200' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between px-2 mb-1.5">
                            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                              Anak-anak ({group.children.length})
                            </p>
                            {allowEdit && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setLinkTargetFamily(group);
                                  setLinkTargetCategory('child');
                                  setLinkMemberSearch('');
                                  setIsLinkingMember(true);
                                }}
                                className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 hover:bg-blue-50 px-2 py-0.5 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                                title="Tambah Anak ke keluarga ini"
                              >
                                <UserPlus size={12} />
                                <span>+ Anak</span>
                              </button>
                            )}
                          </div>
                          {isChildOver && (
                            <div className="pointer-events-none py-1.5 px-3 mb-2 rounded-xl bg-blue-100 text-blue-800 text-xs font-bold text-center border border-blue-200 flex items-center justify-center gap-1.5 shadow-2xs">
                              <ArrowRightLeft size={13} />
                              <span>Lepaskan di sini untuk pindahkan ke Anak-anak</span>
                            </div>
                          )}
                          {group.children.length === 0 ? (
                            <div className={`text-xs text-center py-3 rounded-xl border border-dashed transition-all ${
                              isChildOver ? 'border-blue-400 bg-blue-100/70 text-blue-800 font-bold' : 'border-gray-200 bg-white text-gray-400 italic'
                            }`}>
                              {isChildOver ? 'Lepaskan di sini' : 'Belum ada anak yang terdaftar (bisa drag ke sini)'}
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              {group.children.map(m => renderMemberRow(m, 'child'))}
                            </div>
                          )}
                        </div>

                        {/* Cucu-cucu Section Dropzone */}
                        <div
                          onDragOver={(e) => {
                            if (allowEdit && draggingMember && draggingMember.familyKey === group.key && draggingMember.currentCategory !== 'grandchild') {
                              e.preventDefault();
                              e.dataTransfer.dropEffect = 'move';
                              if (!isGrandchildOver) setDragOverZone(`${group.key}:grandchild`);
                            }
                          }}
                          onDragLeave={(e) => {
                            if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                            if (isGrandchildOver) setDragOverZone(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            setDragOverZone(null);
                            if (draggingMember && draggingMember.familyKey === group.key && draggingMember.currentCategory !== 'grandchild') {
                              handleMoveMemberCategory(draggingMember.member, group.key, 'grandchild');
                              setDraggingMember(null);
                            }
                          }}
                          className={`rounded-2xl transition-all p-2 ${
                            isGrandchildOver ? 'bg-blue-50/80 border-2 border-dashed border-blue-400 ring-2 ring-blue-200' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between px-2 mb-1.5">
                            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                              Cucu-cucu ({group.grandchildren.length})
                            </p>
                            {allowEdit && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setLinkTargetFamily(group);
                                  setLinkTargetCategory('grandchild');
                                  setLinkMemberSearch('');
                                  setIsLinkingMember(true);
                                }}
                                className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 hover:bg-blue-50 px-2 py-0.5 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                                title="Tambah Cucu ke keluarga ini"
                              >
                                <UserPlus size={12} />
                                <span>+ Cucu</span>
                              </button>
                            )}
                          </div>
                          {isGrandchildOver && (
                            <div className="pointer-events-none py-1.5 px-3 mb-2 rounded-xl bg-blue-100 text-blue-800 text-xs font-bold text-center border border-blue-200 flex items-center justify-center gap-1.5 shadow-2xs">
                              <ArrowRightLeft size={13} />
                              <span>Lepaskan di sini untuk pindahkan ke Cucu-cucu</span>
                            </div>
                          )}
                          {group.grandchildren.length === 0 ? (
                            <div className={`text-xs text-center py-3 rounded-xl border border-dashed transition-all ${
                              isGrandchildOver ? 'border-blue-400 bg-blue-100/70 text-blue-800 font-bold' : 'border-gray-200 bg-white text-gray-400 italic'
                            }`}>
                              {isGrandchildOver ? 'Lepaskan di sini' : 'Belum ada cucu yang terdaftar (bisa drag ke sini)'}
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              {group.grandchildren.map(m => renderMemberRow(m, 'grandchild'))}
                            </div>
                          )}
                        </div>

                        {/* Anggota Lainnya Section */}
                        {group.otherMembers.length > 0 && (
                          <div className="p-2">
                            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider px-2 mb-1.5">
                              Anggota Lainnya ({group.otherMembers.length})
                            </p>
                            <div className="space-y-1.5">
                              {group.otherMembers.map(m => renderMemberRow(m, 'other'))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Quick Info Modal */}
      <MemberQuickInfoModal
        member={selectedMemberForInfo}
        onClose={() => setSelectedMemberForInfo(null)}
      />

      {/* Calendar Picker Modal */}
      <CalendarModal
        isOpen={calendarOpen}
        onClose={() => setCalendarOpen(false)}
        selectedDate={date}
        onSelectDate={d => setDate(d)}
        sessions={sessions}
      />

      {/* Add Member to Family Modal (Pilih dari Data Jemaat Umum) */}
      {isLinkingMember && linkTargetFamily && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-2xl shadow-xl border border-gray-200 w-full max-w-lg overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between bg-gray-50/50">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center">
                  <UserPlus size={16} />
                </div>
                <div>
                  <h3 className="font-bold text-gray-900 text-sm">Tambah Anggota ke {linkTargetFamily.familyName}</h3>
                  <p className="text-xs text-gray-500">Pilih anggota dari Data Jemaat Umum (bukan ketik manual)</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsLinkingMember(false);
                  setLinkTargetFamily(null);
                  setLinkMemberSearch('');
                }}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Category selection selector tabs */}
            <div className="px-5 pt-3 pb-2 bg-gray-50/60 border-b border-gray-100 flex items-center gap-2 flex-wrap">
              <span className="text-xs font-semibold text-gray-500 mr-1">Tambahkan sebagai:</span>
              <button
                type="button"
                onClick={() => setLinkTargetCategory('parent')}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  linkTargetCategory === 'parent'
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-100'
                }`}
              >
                Orang Tua / Pasangan
              </button>
              <button
                type="button"
                onClick={() => setLinkTargetCategory('child')}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  linkTargetCategory === 'child'
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-100'
                }`}
              >
                Anak
              </button>
              <button
                type="button"
                onClick={() => setLinkTargetCategory('grandchild')}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  linkTargetCategory === 'grandchild'
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-100'
                }`}
              >
                Cucu
              </button>
            </div>

            {/* Search input in modal */}
            <div className="p-4 border-b border-gray-100 bg-white">
              <div className="relative">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="text"
                  value={linkMemberSearch}
                  onChange={(e) => setLinkMemberSearch(e.target.value)}
                  placeholder="Ketik nama jemaat untuk mencari..."
                  className="w-full pl-9 pr-4 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-gray-50/50"
                  autoFocus
                />
              </div>
            </div>

            {/* Member Candidates List from Congregation */}
            <div className="flex-1 overflow-y-auto p-4 space-y-2 divide-y divide-gray-50">
              {(() => {
                const existingIds = new Set(linkTargetFamily.allMembers.map(m => m.id));
                const q = linkMemberSearch.trim().toLowerCase();
                const candidates = members.filter(m => {
                  if (existingIds.has(m.id)) return false;
                  if (!q) return true;
                  return m.name.toLowerCase().includes(q) || (m.nickname && m.nickname.toLowerCase().includes(q));
                }).slice(0, 30);

                if (candidates.length === 0) {
                  return (
                    <div className="py-8 text-center text-gray-400 text-xs">
                      {q ? `Tidak ada jemaat dengan nama "${linkMemberSearch}"` : 'Tidak ada jemaat lain'}
                    </div>
                  );
                }

                return candidates.map(candidate => (
                  <div
                    key={candidate.id}
                    className="flex items-center justify-between gap-3 pt-2 first:pt-0"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar name={candidate.name} photoUrl={candidate.photoUrl} present={present.has(candidate.id)} />
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-900 text-sm truncate">{candidate.name}</p>
                        <p className="text-xs text-gray-400 truncate">
                          {candidate.nickname ? `Panggilan: ${candidate.nickname} • ` : ''}
                          Status: {STATUS_LABEL[candidate.status || 'active'] || candidate.status || 'Aktif'}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={savingLink}
                      onClick={() => handleAddMemberToFamily(candidate, linkTargetCategory, keepModalOpenAfterAdd)}
                      className="shrink-0 px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white transition-all active:scale-95 cursor-pointer disabled:opacity-50 flex items-center gap-1"
                    >
                      {savingLink ? <Loader2 size={13} className="animate-spin" /> : <UserPlus size={13} />}
                      <span>Pilih</span>
                    </button>
                  </div>
                ));
              })()}
            </div>

            <div className="p-3 bg-gray-50 border-t border-gray-100 flex items-center justify-between gap-2 flex-wrap">
              <label className="flex items-center gap-2 cursor-pointer select-none text-xs text-gray-700">
                <input
                  type="checkbox"
                  checked={keepModalOpenAfterAdd}
                  onChange={(e) => setKeepModalOpenAfterAdd(e.target.checked)}
                  className="rounded text-blue-600 focus:ring-blue-500 w-4 h-4 cursor-pointer"
                />
                <span className="font-semibold text-gray-800">Tetap buka modal untuk tambah anggota lain</span>
              </label>

              <button
                type="button"
                onClick={() => {
                  const targetKey = linkTargetFamily?.key;
                  setIsLinkingMember(false);
                  setLinkTargetFamily(null);
                  setLinkMemberSearch('');
                  if (targetKey) {
                    setTimeout(() => {
                      const el = document.getElementById(`family-card-${targetKey}`) ||
                                 document.querySelector(`[data-family-key="${targetKey}"]`);
                      if (el) {
                        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      }
                    }, 150);
                  }
                }}
                className="px-4 py-2 text-xs font-bold text-gray-700 hover:text-gray-900 bg-white hover:bg-gray-100 border border-gray-200 rounded-xl transition-colors cursor-pointer shadow-2xs"
              >
                Selesai / Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create New Family Card Modal (Pilih Jemaat untuk Dijadikan Kepala / Kartu Keluarga) */}
      {isCreatingFamilyCard && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-2xl shadow-xl border border-gray-200 w-full max-w-lg overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between bg-purple-50/60">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-purple-600 text-white flex items-center justify-center">
                  <Home size={16} />
                </div>
                <div>
                  <h3 className="font-bold text-gray-900 text-sm">Buat Kartu Keluarga Baru</h3>
                  <p className="text-xs text-gray-500">Pilih jemaat untuk dijadikan kartu keluarga (misal: Andreos)</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsCreatingFamilyCard(false);
                  setCreateFamilyCardSearch('');
                }}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Search Input */}
            <div className="p-4 border-b border-gray-100 bg-white">
              <div className="relative">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="text"
                  value={createFamilyCardSearch}
                  onChange={(e) => setCreateFamilyCardSearch(e.target.value)}
                  placeholder="Ketik nama jemaat (misal: 'Andreos', 'Andre', dll)..."
                  className="w-full pl-9 pr-4 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500 bg-gray-50/50"
                  autoFocus
                />
              </div>
              <p className="text-[11px] text-gray-400 mt-1.5 px-0.5">
                Pilih jemaat yang ingin dibuatkan kartu keluarga agar Anda bisa menambahkan istri dan anak-anaknya.
              </p>
            </div>

            {/* Candidates list */}
            <div className="flex-1 overflow-y-auto p-4 space-y-2 divide-y divide-gray-50">
              {(() => {
                const q = createFamilyCardSearch.trim().toLowerCase();
                const candidates = members.filter(m => {
                  if (!q) return true;
                  return m.name.toLowerCase().includes(q) || (m.nickname && m.nickname.toLowerCase().includes(q));
                }).slice(0, 30);

                if (candidates.length === 0) {
                  return (
                    <div className="py-8 text-center text-gray-400 text-xs">
                      {q ? `Tidak ada jemaat dengan nama "${createFamilyCardSearch}"` : 'Ketik nama jemaat di atas'}
                    </div>
                  );
                }

                return candidates.map(candidate => {
                  const isAlreadyInFamily = familyMemberIds.has(candidate.id);
                  return (
                    <div
                      key={candidate.id}
                      className="flex items-center justify-between gap-3 pt-2 first:pt-0"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar name={candidate.name} photoUrl={candidate.photoUrl} present={present.has(candidate.id)} />
                        <div className="min-w-0">
                          <p className="font-semibold text-gray-900 text-sm truncate">{candidate.name}</p>
                          <div className="flex items-center gap-2 text-xs text-gray-400 mt-0.5">
                            {candidate.nickname && <span>Panggilan: {candidate.nickname}</span>}
                            <span>·</span>
                            <span>{STATUS_LABEL[candidate.status || 'active'] || 'Aktif'}</span>
                            {isAlreadyInFamily && (
                              <span className="text-[10px] bg-purple-50 text-purple-700 px-1.5 rounded font-bold">
                                Sudah Ada Keluarga
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {isAlreadyInFamily ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setIsCreatingFamilyCard(false);
                              setCreateFamilyCardSearch('');
                              setViewMode('family');
                              setFilter('all');
                              setSearch('');
                              setExpandedFamilies(prev => {
                                const next = new Set(prev);
                                next.add(candidate.id);
                                return next;
                              });
                              setRecentlyEditedFamilyKey(candidate.id);
                              setTimeout(() => setRecentlyEditedFamilyKey(null), 5000);
                              setTimeout(() => {
                                const el = document.getElementById(`family-card-${candidate.id}`) ||
                                           document.querySelector(`[data-family-key="${candidate.id}"]`) ||
                                           document.querySelector(`[data-member-ids*="${candidate.id}"]`);
                                if (el) {
                                  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                }
                              }, 300);
                            }}
                            className="px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-gray-100 hover:bg-gray-200 text-gray-700 transition-all active:scale-95 cursor-pointer shadow-2xs"
                            title="Buka kartu keluarga yang sudah ada"
                          >
                            Buka Keluarga
                          </button>
                          <button
                            type="button"
                            disabled={savingLink}
                            onClick={() => handleCreateFamilyCard(candidate)}
                            className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white transition-all active:scale-95 cursor-pointer disabled:opacity-50 flex items-center gap-1 shadow-2xs"
                            title="Pisahkan jemaat ini agar memiliki Kartu Keluarga mandiri"
                          >
                            {savingLink ? <Loader2 size={13} className="animate-spin" /> : <Home size={13} />}
                            <span>Jadikan Sendiri</span>
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={savingLink}
                          onClick={() => handleCreateFamilyCard(candidate)}
                          className="shrink-0 px-3 py-1.5 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white transition-all active:scale-95 cursor-pointer disabled:opacity-50 flex items-center gap-1.5 shadow-2xs"
                        >
                          {savingLink ? <Loader2 size={13} className="animate-spin" /> : <Home size={13} />}
                          <span>Jadikan Keluarga</span>
                        </button>
                      )}
                    </div>
                  );
                });
              })()}
            </div>

            <div className="p-3 bg-gray-50 border-t border-gray-100 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setIsCreatingFamilyCard(false);
                  setCreateFamilyCardSearch('');
                }}
                className="px-4 py-2 text-xs font-bold text-gray-700 hover:text-gray-900 bg-white hover:bg-gray-100 border border-gray-200 rounded-xl transition-colors cursor-pointer shadow-2xs"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Add Modal – tambah jemaat visitor / non-IR ke sesi ini */}
      {isManualAddOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[80vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
              <div>
                <h3 className="text-sm font-bold text-gray-900">Tambah Jemaat ke Sesi Ini</h3>
                <p className="text-xs text-gray-400 mt-0.5">Cari jemaat visitor / non-rutin untuk ditandai hadir</p>
              </div>
              <button
                onClick={() => { setIsManualAddOpen(false); setManualAddSearch(''); }}
                className="text-gray-400 hover:text-gray-700 cursor-pointer p-1 rounded-lg hover:bg-gray-100 transition-colors"
              >
                <X size={16} />
              </button>
            </div>
            <div className="px-4 py-3 border-b border-gray-100">
              <input
                autoFocus
                type="text"
                placeholder="Cari nama jemaat..."
                value={manualAddSearch}
                onChange={e => setManualAddSearch(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-gray-50">
              {members
                .filter(m => m.name.toLowerCase().includes(manualAddSearch.toLowerCase()))
                .sort((a, b) => a.name.localeCompare(b.name))
                .map(m => {
                  const isPresent = present.has(m.id);
                  const isIR = isIbadahRayaMember(m);
                  return (
                    <div
                      key={m.id}
                      onClick={() => {
                        if (!canEdit || isSessionLocked) return;
                        isDirtyRef.current = true;
                        setIsEditing(true);
                        setSaved(false);
                        setSaveSuccessNotice('');
                        setPresent(prev => {
                          const next = new Set(prev);
                          if (isPresent) {
                            next.delete(m.id);
                            explicitlyUncheckedRef.current.add(m.id);
                          } else {
                            next.add(m.id);
                            explicitlyUncheckedRef.current.delete(m.id);
                          }
                          return next;
                        });
                      }}
                      className={`flex items-center gap-3 px-4 py-3 cursor-pointer transition-colors ${isPresent ? 'bg-emerald-50' : 'hover:bg-gray-50'}`}
                    >
                      <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-all ${isPresent ? 'bg-emerald-500 border-emerald-500' : 'border-gray-300'}`}>
                        {isPresent && <Check size={11} className="text-white" strokeWidth={3} />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-semibold text-gray-900 truncate">{m.name}</div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          {!isIR && (
                            <span className="text-[10px] bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded-full font-medium">
                              {m.status === 'visitor' || m.status === 'visitors' ? 'Visitor' : m.status === 'inactive' ? 'Tidak Aktif' : 'Non-IR'}
                            </span>
                          )}
                          {m.ibadah && m.ibadah.length > 0 && (
                            <span className="text-[10px] text-gray-400">{m.ibadah.join(', ')}</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>
            <div className="px-4 py-3 border-t border-gray-100 flex justify-end">
              <button
                onClick={() => { setIsManualAddOpen(false); setManualAddSearch(''); }}
                className="px-4 py-2 text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white rounded-xl cursor-pointer transition-colors"
              >
                Selesai
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AI Face Recognition Camera Attendance Scanner Modal */}
      <FaceAttendanceScannerModal
        isOpen={showFaceScanner}
        onClose={() => setShowFaceScanner(false)}
        members={members}
        presentIds={present}
        attendanceDate={date}
        sessionKey={sessionId}
        sessionLabel={sessionLabel}
        onMarkPresent={handleFaceScanPresent}
      />
    </div>
  );
}


// ─── Report Tab ──────────────────────────────────────────────────────────────
type SessionCol = {
  key: string;
  date: string;
  slot: WorshipSessionSlot | 'legacy';
  shortDate: string;
  slotBadge: string;
  exportLabel: string;
  sessionId: string;
  session?: Session;
};

function ReportSummary({
  members,
  sessions,
  canEdit,
  onSelectDate,
  onDeleteSession,
}: {
  members: Member[];
  sessions: Session[];
  canEdit?: boolean;
  onSelectDate?: (date: string, slot?: WorshipSessionSlot) => void;
  onDeleteSession?: (sessionId: string, date: string, label: string) => void;
}) {
  const now = new Date();
  const todayStr = fmt(now);

  const [view, setView] = useState<'weekly' | 'monthly' | 'yearly'>('weekly');
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    // If sessions exist, default to the latest session date, else today
    if (sessions.length > 0) {
      const sorted = [...sessions].sort((a, b) => b.date.localeCompare(a.date));
      return sorted[0].date;
    }
    return todayStr;
  });

  const [year, setYear] = useState(() => {
    if (sessions.length > 0) {
      const sorted = [...sessions].sort((a, b) => b.date.localeCompare(a.date));
      return Number(sorted[0].date.slice(0, 4));
    }
    return now.getFullYear();
  });

  const [month, setMonth] = useState(() => {
    if (sessions.length > 0) {
      const sorted = [...sessions].sort((a, b) => b.date.localeCompare(a.date));
      return Number(sorted[0].date.slice(5, 7));
    }
    return now.getMonth() + 1;
  });

  const [search, setSearch] = useState('');
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [selectedMemberForInfo, setSelectedMemberForInfo] = useState<Member | null>(null);

  const currentWeek = useMemo(() => getWeekInfo(selectedDate), [selectedDate]);
  const sundays = useMemo(() => sundaysInMonth(year, month), [year, month]);

  const [reportStatusFilter, setReportStatusFilter] = useState<'absen_hari_h' | 'jarang_aktif' | 'hadir_hari_h' | 'tidak_aktif'>('absen_hari_h');
  const [hariHSessionFilter, setHariHSessionFilter] = useState<'all' | 'pagi' | 'sore'>('all');
  const [reportSessionScope, setReportSessionScope] = useState<'all' | 'pagi' | 'sore'>('all');
  const [brokenPhotoIds, setBrokenPhotoIds] = useState<Set<string>>(new Set());

  const inactiveMembers = useMemo(() => {
    const ids = getInactiveMembers(members, sessions);
    return members.filter(m => ids.includes(m.id));
  }, [members, sessions]);

  const latestGeneralDate = useMemo(() => {
    const gen = sessions
      .filter(s => s.serviceType === SERVICE_TYPE)
      .sort((a, b) => b.date.localeCompare(a.date));
    return gen[0]?.date || null;
  }, [sessions]);

  const latestDateSessions = useMemo(() => {
    if (!latestGeneralDate) return [];
    return sessions.filter(s => s.serviceType === SERVICE_TYPE && s.date === latestGeneralDate);
  }, [sessions, latestGeneralDate]);

  const latestPagiSet = useMemo(() => {
    const s = latestGeneralDate ? findSessionForDateAndSlot(latestDateSessions, latestGeneralDate, 'pagi') : undefined;
    return new Set(s?.presentIds || []);
  }, [latestDateSessions, latestGeneralDate]);

  const latestSoreSet = useMemo(() => {
    const s = latestGeneralDate ? findSessionForDateAndSlot(latestDateSessions, latestGeneralDate, 'sore') : undefined;
    return new Set(s?.presentIds || []);
  }, [latestDateSessions, latestGeneralDate]);

  const hasLatestSplitSessions = useMemo(() => {
    return latestDateSessions.some(s => getSessionSlot(s) === 'pagi' || getSessionSlot(s) === 'sore');
  }, [latestDateSessions]);

  const activeIRMembers = useMemo(() => members.filter(isIbadahRayaMember), [members]);

  const statusFilteredList = useMemo(() => {
    const latestPresentSet = new Set<string>();
    if (hariHSessionFilter === 'pagi') {
      latestPagiSet.forEach(id => latestPresentSet.add(id));
    } else if (hariHSessionFilter === 'sore') {
      latestSoreSet.forEach(id => latestPresentSet.add(id));
    } else {
      latestDateSessions.forEach(s => (s.presentIds || []).forEach(id => latestPresentSet.add(id)));
    }

    if (reportStatusFilter === 'absen_hari_h') {
      return activeIRMembers
        .filter(m => !latestPresentSet.has(m.id))
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    if (reportStatusFilter === 'hadir_hari_h') {
      return activeIRMembers
        .filter(m => latestPresentSet.has(m.id))
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    if (reportStatusFilter === 'tidak_aktif') {
      return members
        .filter(m => {
          const st = (m.status || '').toLowerCase().trim();
          return st === 'inactive' || st === 'tidak aktif' || st === 'non-aktif' || st === 'nonaktif' || st === 'visitor' || st === 'visitors' || st === 'tamu';
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    return [...inactiveMembers].sort((a, b) => a.name.localeCompare(b.name));
  }, [reportStatusFilter, hariHSessionFilter, activeIRMembers, latestDateSessions, latestPagiSet, latestSoreSet, members, inactiveMembers]);

  // Navigate weeks
  const prevWeek = () => {
    const d = new Date(selectedDate);
    d.setDate(d.getDate() - 7);
    setSelectedDate(fmt(d));
  };

  const nextWeek = () => {
    const d = new Date(selectedDate);
    d.setDate(d.getDate() + 7);
    setSelectedDate(fmt(d));
  };

  const prevMonth = () => {
    if (month === 1) { setMonth(12); setYear(y => y - 1); }
    else setMonth(m => m - 1);
  };

  const nextMonth = () => {
    if (month === 12) { setMonth(1); setYear(y => y + 1); }
    else setMonth(m => m + 1);
  };

  // Sessions matching current period & session scope (Semua / Pagi / Sore)
  const scopedSessions = useMemo(() => {
    if (reportSessionScope === 'all') return sessions;
    if (reportSessionScope === 'pagi') {
      return sessions.filter(s => {
        const slot = getSessionSlot(s);
        return slot === 'pagi' || slot === 'legacy';
      });
    }
    return sessions.filter(s => getSessionSlot(s) === 'sore');
  }, [sessions, reportSessionScope]);

  const relevantSessions = useMemo(() => {
    if (view === 'weekly') {
      return scopedSessions.filter(s => currentWeek.dates.includes(s.date));
    } else if (view === 'monthly') {
      const prefix = `${year}-${pad2(month)}`;
      return scopedSessions.filter(s => s.date.startsWith(prefix));
    } else {
      return scopedSessions.filter(s => s.date.startsWith(String(year)));
    }
  }, [scopedSessions, view, currentWeek, year, month]);

  // Dates & Session Columns for the table (supports Pagi & Sore split as well as legacy single sessions)
  const sessionCols = useMemo<SessionCol[]>(() => {
    let baseDates: string[] = [];
    if (view === 'weekly') {
      const sessionDatesInWeek = relevantSessions.map(s => s.date);
      baseDates = [...new Set([currentWeek.sundayDate, ...sessionDatesInWeek])].sort();
    } else if (view === 'monthly') {
      baseDates = [...new Set([...sundays, ...relevantSessions.map(s => s.date)])].sort();
    } else {
      baseDates = [...new Set(relevantSessions.map(s => s.date))].sort();
    }

    const hasSplitInPeriod = relevantSessions.some(s => {
      const slot = getSessionSlot(s);
      return slot === 'pagi' || slot === 'sore';
    });

    const cols: SessionCol[] = [];
    for (const d of baseDates) {
      const shortDate = `${d.slice(8)}/${d.slice(5, 7)}`;
      const pagiSess = sessions.find(s => s.date === d && getSessionSlot(s) === 'pagi');
      const soreSess = sessions.find(s => s.date === d && getSessionSlot(s) === 'sore');
      const legacySess = sessions.find(s => s.date === d && getSessionSlot(s) === 'legacy');

      if (legacySess && !pagiSess && !soreSess) {
        cols.push({
          key: legacySess.id,
          date: d,
          slot: 'legacy',
          shortDate,
          slotBadge: '',
          exportLabel: d.slice(5),
          sessionId: legacySess.id,
          session: legacySess,
        });
      } else if (pagiSess || soreSess) {
        const effPagi = pagiSess || legacySess;
        if (view !== 'yearly' || effPagi) {
          cols.push({
            key: effPagi?.id || getDefaultSessionId(d, 'pagi'),
            date: d,
            slot: 'pagi',
            shortDate,
            slotBadge: 'Pagi',
            exportLabel: `${d.slice(5)} (Pagi)`,
            sessionId: effPagi?.id || getDefaultSessionId(d, 'pagi'),
            session: effPagi,
          });
        }
        if (view !== 'yearly' || soreSess) {
          cols.push({
            key: soreSess?.id || getDefaultSessionId(d, 'sore'),
            date: d,
            slot: 'sore',
            shortDate,
            slotBadge: 'Sore',
            exportLabel: `${d.slice(5)} (Sore)`,
            sessionId: soreSess?.id || getDefaultSessionId(d, 'sore'),
            session: soreSess,
          });
        }
      } else if (view === 'weekly' || (view === 'monthly' && (year >= 2027 || hasSplitInPeriod || d >= '2027-01-01'))) {
        // Placeholder columns for split sessions (Pagi & Sore) so admin can edit either directly
        cols.push({
          key: getDefaultSessionId(d, 'pagi'),
          date: d,
          slot: 'pagi',
          shortDate,
          slotBadge: 'Pagi',
          exportLabel: `${d.slice(5)} (Pagi)`,
          sessionId: getDefaultSessionId(d, 'pagi'),
        });
        cols.push({
          key: getDefaultSessionId(d, 'sore'),
          date: d,
          slot: 'sore',
          shortDate,
          slotBadge: 'Sore',
          exportLabel: `${d.slice(5)} (Sore)`,
          sessionId: getDefaultSessionId(d, 'sore'),
        });
      } else if (view !== 'yearly') {
        cols.push({
          key: getDefaultSessionId(d, 'pagi'),
          date: d,
          slot: 'legacy',
          shortDate,
          slotBadge: '',
          exportLabel: d.slice(5),
          sessionId: `sess_${d}_Ibadah_Umum`,
        });
      }
    }
    const filteredCols = reportSessionScope === 'all'
      ? cols
      : cols.filter(c => reportSessionScope === 'pagi' ? (c.slot === 'pagi' || c.slot === 'legacy') : c.slot === 'sore');
    return filteredCols;
  }, [view, currentWeek, sundays, relevantSessions, sessions, year, reportSessionScope]);

  const getColPresentIds = (col: SessionCol) => col.session?.presentIds || [];
  const totalByCol = (col: SessionCol) => getColPresentIds(col).length;
  // Counts every session attended (so attending both Pagi & Sore in the same week = 2!)
  const totalByMember = (memberId: string) =>
    sessionCols.filter(col => getColPresentIds(col).includes(memberId)).length;

  // Accurate Weekly Average Attendance (sums Pagi + Sore within the same week, divided by active weeks)
  const avgWeeklyAttendance = useMemo(() => {
    const byWeek = new Map<string, number>();
    for (const s of relevantSessions) {
      const wKey = getWeekInfo(s.date).sundayDate;
      byWeek.set(wKey, (byWeek.get(wKey) || 0) + (s.presentIds?.length || 0));
    }
    const vals = Array.from(byWeek.values());
    if (vals.length === 0) return 0;
    return Math.round(vals.reduce((sum, v) => sum + v, 0) / vals.length);
  }, [relevantSessions]);

  const filteredMembers = useMemo(() =>
    members
      .filter(m => isIbadahRayaMember(m))
      .filter(m => m.name.toLowerCase().includes(search.toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name)),
    [members, search]);

  // ─── Chart Data Preparation ──────────────────────────────────────────────
  const chartData = useMemo(() => {
    let result: Array<any> = [];
    if (view === 'weekly') {
      // Recent 7 weeks ending around currentWeek (sums Pagi + Sore in each week)
      const weeksData = [];
      const baseDate = new Date(currentWeek.sundayDate);

      for (let i = -5; i <= 1; i++) {
        const target = new Date(baseDate);
        target.setDate(baseDate.getDate() + (i * 7));
        const wInfo = getWeekInfo(fmt(target));
        const weekSess = scopedSessions.filter(s => wInfo.dates.includes(s.date));
        const count = weekSess.reduce((sum, s) => sum + (s.presentIds?.length || 0), 0);
        const pagiCount = weekSess
          .filter(s => getSessionSlot(s) === 'pagi' || getSessionSlot(s) === 'legacy')
          .reduce((sum, s) => sum + (s.presentIds?.length || 0), 0);
        const soreCount = weekSess
          .filter(s => getSessionSlot(s) === 'sore')
          .reduce((sum, s) => sum + (s.presentIds?.length || 0), 0);

        const isCurrent = wInfo.sundayDate === currentWeek.sundayDate;

        const newMembersCount = members.filter(m => {
          const jd = (m.joinDate || m.createdAt || '').slice(0, 10);
          return jd >= wInfo.monday && jd <= wInfo.sunday;
        }).length;

        weeksData.push({
          key: wInfo.sundayDate,
          label: wInfo.shortLabel,
          periodName: `Minggu (${wInfo.shortLabel})`,
          fullLabel: `Minggu: ${wInfo.label}`,
          hadir: count,
          pagiCount: soreCount > 0 || weekSess.some(s => getSessionSlot(s) === 'pagi') ? pagiCount : 0,
          soreCount,
          delta: 0,
          newMembers: newMembersCount,
          isCurrent,
          totalMembers: members.length,
          dateStr: wInfo.sundayDate,
          weekSessions: weekSess,
        });
      }
      result = weeksData;
    } else if (view === 'monthly') {
      // Per session in that month (shows Pagi & Sore separately when split!)
      result = sessionCols.map(col => {
        const count = totalByCol(col);
        const parts = col.date.split('-');
        const dateObj = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
        const label = col.slotBadge ? `${parts[2]}/${parts[1]} ${col.slotBadge}` : `${parts[2]}/${parts[1]}`;

        const newMembersCount = members.filter(m => {
          const jd = (m.joinDate || m.createdAt || '').slice(0, 10);
          return jd === col.date;
        }).length;

        return {
          key: col.key,
          label,
          periodName: `Ibadah ${label}`,
          fullLabel: `${dateObj.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${col.slotBadge ? ` (${col.slotBadge})` : ''}`,
          hadir: count,
          pagiCount: 0,
          soreCount: 0,
          delta: 0,
          newMembers: newMembersCount,
          isCurrent: col.date === selectedDate,
          totalMembers: members.length,
          dateStr: col.date,
          slot: col.slot === 'legacy' ? 'pagi' : col.slot,
          sessionId: col.sessionId,
        };
      });
    } else {
      // Yearly: 12 months (average weekly attendance per month, summing Pagi+Sore per week)
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
      result = months.map((mName, idx) => {
        const mPrefix = `${year}-${pad2(idx + 1)}`;
        const mSessions = scopedSessions.filter(s => s.date.startsWith(mPrefix));
        const byWeek = new Map<string, number>();
        let pagiTotal = 0;
        let soreTotal = 0;
        for (const s of mSessions) {
          const wKey = getWeekInfo(s.date).sundayDate;
          const cnt = s.presentIds?.length || 0;
          byWeek.set(wKey, (byWeek.get(wKey) || 0) + cnt);
          const slot = getSessionSlot(s);
          if (slot === 'sore') soreTotal += cnt;
          else pagiTotal += cnt;
        }
        const weekCount = byWeek.size;
        const total = mSessions.reduce((sum, s) => sum + (s.presentIds?.length || 0), 0);
        const avg = weekCount > 0 ? Math.round(total / weekCount) : 0;

        const newMembersCount = members.filter(m => {
          const jd = (m.joinDate || m.createdAt || '').slice(0, 7);
          return jd === mPrefix;
        }).length;

        return {
          key: mPrefix,
          label: mName,
          periodName: `Bulan ${mName}`,
          fullLabel: `Bulan ${monthLabel(year, idx + 1)}`,
          hadir: avg,
          pagiCount: soreTotal > 0 ? pagiTotal : 0,
          soreCount: soreTotal,
          delta: 0,
          newMembers: newMembersCount,
          sessionsCount: mSessions.length,
          totalMembers: members.length,
          dateStr: `${mPrefix}-01`,
        };
      });
    }

    // Calculate delta relative to previous period item
    for (let i = 0; i < result.length; i++) {
      if (i > 0) {
        result[i].delta = result[i].hadir - result[i - 1].hadir;
      }
    }
    return result;
  }, [view, currentWeek, scopedSessions, sessionCols, members, year, month, selectedDate]);

  const avgAttendance = useMemo(() => {
    const valid = chartData.filter(d => d.hadir > 0);
    if (valid.length === 0) return 0;
    return Math.round(valid.reduce((sum, d) => sum + d.hadir, 0) / valid.length);
  }, [chartData]);

  const maxAttendance = useMemo(() => {
    return chartData.reduce((max, d) => (d.hadir > max ? d.hadir : max), 0);
  }, [chartData]);

  const exportCSV = () => {
    const header = ['No', 'Nama', ...sessionCols.map(c => c.exportLabel), 'Total'];
    const rows = filteredMembers.map((m, i) => [
      i + 1,
      m.name,
      ...sessionCols.map(c => getColPresentIds(c).includes(m.id) ? '1' : '-'),
      totalByMember(m.id),
    ]);
    const totalRow = [
      '',
      'TOTAL HADIR',
      ...sessionCols.map(c => totalByCol(c)),
      relevantSessions.reduce((s, sess) => s + (sess.presentIds?.length || 0), 0),
    ];
    const csv = [header, ...rows, totalRow]
      .map(r => r.map(c => `"${c}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const exportName = view === 'weekly'
      ? `Ibadah_Umum_Minggu_${currentWeek.sundayDate}`
      : view === 'monthly'
      ? `Ibadah_Umum_${year}_${pad2(month)}`
      : `Ibadah_Umum_${year}`;
    a.download = `${exportName}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Top controls */}
      <div className="flex flex-wrap gap-3 items-center">
        {/* View toggle */}
        <div className="flex bg-gray-100 rounded-xl p-1 shadow-inner">
          {(['weekly', 'monthly', 'yearly'] as const).map(v => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-all cursor-pointer ${
                view === v
                  ? 'bg-white text-blue-700 shadow-sm'
                  : 'text-gray-500 hover:text-gray-800'
              }`}
            >
              {v === 'weekly' ? 'Per Minggu' : v === 'monthly' ? 'Per Bulan' : 'Per Tahun'}
            </button>
          ))}
        </div>

        {/* Session scope filter (Semua / Pagi / Sore) */}
        <div className="flex bg-gray-100 rounded-xl p-1 shadow-inner">
          {([
            { id: 'all', label: 'Semua (Pagi+Sore)' },
            { id: 'pagi', label: 'Sesi Pagi' },
            { id: 'sore', label: 'Sesi Sore' },
          ] as const).map(opt => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setReportSessionScope(opt.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                reportSessionScope === opt.id
                  ? opt.id === 'pagi'
                    ? 'bg-amber-500 text-white shadow-sm'
                    : opt.id === 'sore'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-white text-blue-700 shadow-sm'
                  : 'text-gray-500 hover:text-gray-800'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Dynamic Period Navigator */}
        {view === 'weekly' && (
          <div className="flex items-center gap-2 flex-wrap">
            <button onClick={prevWeek} className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 bg-white cursor-pointer" title="Minggu Sebelumnya">
              <ChevronLeft size={16} />
            </button>
            <div className="px-3 py-1.5 bg-white border border-gray-200 rounded-xl text-sm font-semibold text-gray-800">
              {currentWeek.label}
            </div>
            <button onClick={nextWeek} className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 bg-white cursor-pointer" title="Minggu Selanjutnya">
              <ChevronRight size={16} />
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate(todayStr)}
              className="text-xs px-2.5 py-2 rounded-xl border border-gray-200 hover:bg-gray-50 bg-white text-gray-700 font-medium cursor-pointer"
            >
              Minggu Ini
            </button>
            <button
              type="button"
              onClick={() => setCalendarOpen(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-blue-200 bg-blue-50 text-blue-700 text-xs font-semibold hover:bg-blue-100 transition-colors cursor-pointer"
            >
              <CalendarIcon size={14} /> Pilih dari Kalender
            </button>
          </div>
        )}

        {view === 'monthly' && (
          <div className="flex items-center gap-2">
            <input
              aria-label="Pilih bulan laporan"
              type="month"
              value={`${year}-${pad2(month)}`}
              onChange={e => {
                if (!e.target.value) return;
                const [y, m] = e.target.value.split('-').map(Number);
                setYear(y); setMonth(m);
              }}
              className="border border-gray-200 rounded-xl px-3 py-1.5 text-sm bg-white"
            />
            <button onClick={prevMonth} className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 bg-white cursor-pointer">
              <ChevronLeft size={16} />
            </button>
            <span className="text-sm font-semibold min-w-28 text-center text-gray-800">{monthLabel(year, month)}</span>
            <button onClick={nextMonth} className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 bg-white cursor-pointer">
              <ChevronRight size={16} />
            </button>
            <button
              type="button"
              onClick={() => setCalendarOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-blue-200 bg-blue-50 text-blue-700 text-xs font-semibold hover:bg-blue-100 transition-colors cursor-pointer"
            >
              <CalendarIcon size={14} /> Kalender
            </button>
          </div>
        )}

        {view === 'yearly' && (
          <div className="flex items-center gap-2">
            <input
              aria-label="Pilih tahun laporan"
              type="number"
              min="2000"
              max="2100"
              value={year}
              onChange={e => setYear(Number(e.target.value) || now.getFullYear())}
              className="w-24 border border-gray-200 rounded-xl px-3 py-1.5 text-sm bg-white"
            />
            <button onClick={() => setYear(y => y - 1)} className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 bg-white cursor-pointer">
              <ChevronLeft size={16} />
            </button>
            <span className="text-sm font-semibold">{year}</span>
            <button onClick={() => setYear(y => y + 1)} className="p-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 bg-white cursor-pointer">
              <ChevronRight size={16} />
            </button>
          </div>
        )}

        <button onClick={exportCSV}
          className="flex items-center gap-2 ml-auto bg-emerald-600 text-white px-5 py-2 rounded-xl text-sm font-semibold hover:bg-emerald-700 shadow-sm cursor-pointer transition-colors">
          <Download size={16} /> Export Excel (CSV)
        </button>
      </div>

      {/* ─── ENHANCED VISUALIZATION CHART ─── */}
      <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-sm space-y-4">
        {/* Chart Header + KPI Pills */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <BarChart3 size={20} className="text-blue-600" />
              <h3 className="font-bold text-gray-900 text-base">
                {view === 'weekly' ? 'Kehadiran Mingguan' : view === 'monthly' ? `Kehadiran per Minggu (${monthLabel(year, month)})` : `Rata-rata Kehadiran per Bulan (${year})`}
              </h3>
            </div>
            <p className="text-xs text-gray-400 mt-0.5">
              {view === 'weekly'
                ? 'Perbandingan kehadiran mingguan dengan rincian kenaikan/penurunan & jemaat baru'
                : 'Grafik interaktif jemaat hadir per sesi ibadah'}
            </p>
          </div>

          {/* Quick Metrics */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="bg-emerald-50 border border-emerald-100 px-3 py-1 rounded-xl text-xs flex items-center gap-1.5 text-emerald-800">
              <TrendingUp size={14} className="text-emerald-600" />
              <span>Tertinggi: <strong>{maxAttendance}</strong></span>
            </div>
            <div className="bg-blue-50 border border-blue-100 px-3 py-1 rounded-xl text-xs flex items-center gap-1.5 text-blue-800">
              <Users size={14} className="text-blue-600" />
              <span>Rata-rata: <strong>{avgAttendance}</strong></span>
            </div>
          </div>
        </div>

        {/* Recharts Bar Container */}
        <div className="w-full h-64 pt-2">
          {chartData.length === 0 || chartData.every(d => d.hadir === 0) ? (
            <div className="w-full h-full flex flex-col items-center justify-center text-gray-400 gap-2 border-2 border-dashed border-gray-100 rounded-xl">
              <BarChart3 size={32} className="opacity-30" />
              <p className="text-sm">Belum ada data kehadiran pada periode ini.</p>
              <button
                type="button"
                onClick={() => setCalendarOpen(true)}
                className="text-xs text-blue-600 font-semibold hover:underline cursor-pointer"
              >
                Buka kalender untuk melihat tanggal yang tersedia
              </button>
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={chartData}
                margin={{ top: 15, right: 10, left: -20, bottom: 5 }}
                onClick={(e: any) => {
                  if (e && e.activePayload && e.activePayload[0]) {
                    const d = e.activePayload[0].payload;
                    if (d.dateStr) {
                      setSelectedDate(d.dateStr);
                    }
                  }
                }}
              >
                <defs>
                  <linearGradient id="barBlue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#3b82f6" stopOpacity={1} />
                    <stop offset="100%" stopColor="#1d4ed8" stopOpacity={0.85} />
                  </linearGradient>
                  <linearGradient id="barActive" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#8b5cf6" stopOpacity={1} />
                    <stop offset="100%" stopColor="#6d28d9" stopOpacity={0.9} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  tickLine={false}
                  axisLine={{ stroke: '#e2e8f0' }}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip content={<CustomChartTooltip />} />
                <Bar dataKey="hadir" radius={[6, 6, 0, 0]} maxBarSize={48}>
                  {chartData.map((entry, index) => (
                    <Cell
                      key={`cell-${index}`}
                      fill={entry.isCurrent ? 'url(#barActive)' : 'url(#barBlue)'}
                      cursor="pointer"
                    />
                  ))}
                </Bar>
                {avgAttendance > 0 && (
                  <ReferenceLine
                    y={avgAttendance}
                    isFront={true}
                    stroke="#10b981"
                    strokeDasharray="4 4"
                    strokeWidth={1.5}
                    label={(props: any) => {
                      const vb = props?.viewBox;
                      if (!vb || typeof vb.x !== 'number' || typeof vb.y !== 'number') return null;
                      const labelText = `Rata-rata: ${avgAttendance}`;
                      const width = Math.max(92, labelText.length * 6.5 + 16);
                      const height = 22;
                      const x = Math.max(vb.x, vb.x + vb.width - width - 8);
                      const y = vb.y - height / 2;

                      return (
                        <g style={{ pointerEvents: 'none' }}>
                          <rect
                            x={x}
                            y={y}
                            width={width}
                            height={height}
                            rx={11}
                            fill="#ffffff"
                            stroke="#10b981"
                            strokeWidth={1.5}
                          />
                          <text
                            x={x + width / 2}
                            y={y + 14.5}
                            textAnchor="middle"
                            fill="#047857"
                            fontSize={10.5}
                            fontWeight={700}
                          >
                            {labelText}
                          </text>
                        </g>
                      );
                    }}
                  />
                )}
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* ─── Data List Breakdown (Kenaikan / Penurunan & Jemaat Baru) ─── */}
        <div className="pt-4 border-t border-gray-100">
          <div className="flex items-center justify-between mb-2.5">
            <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider flex items-center gap-1.5">
              <span>Rincian Per Periode: Kenaikan/Penurunan & Jemaat Baru</span>
            </h4>
            <span className="text-[11px] text-gray-400">
              {view === 'weekly' ? 'Data per minggu' : view === 'monthly' ? 'Data per sesi bulan ini' : 'Data per bulan sepanjang tahun'}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
            {chartData.map((item, idx) => {
              const delta = item.delta || 0;
              const newCount = item.newMembers || 0;
              return (
                <div
                  key={idx}
                  onClick={() => item.dateStr && setSelectedDate(item.dateStr)}
                  className={`p-3 rounded-xl border transition-all cursor-pointer ${
                    item.isCurrent
                      ? 'border-indigo-400 bg-indigo-50/50 shadow-xs ring-1 ring-indigo-200'
                      : 'border-gray-100 bg-gray-50/70 hover:bg-white hover:border-gray-200'
                  }`}
                >
                  <p className="text-[11px] font-bold text-gray-700 truncate" title={item.fullLabel}>
                    {item.label}
                  </p>
                  <div className="mt-1 flex items-baseline justify-between gap-1">
                    <span className="text-base font-extrabold text-gray-900">{item.hadir}</span>
                    <span className="text-[10px] text-gray-500 font-medium">hadir</span>
                  </div>
                  {(item.pagiCount > 0 || item.soreCount > 0) && (
                    <div className="mt-1 flex items-center gap-1.5 text-[10px]">
                      <span className="px-1.5 py-0.2 rounded bg-amber-100/80 text-amber-800 font-semibold">P: {item.pagiCount || 0}</span>
                      <span className="px-1.5 py-0.2 rounded bg-indigo-100/80 text-indigo-800 font-semibold">S: {item.soreCount || 0}</span>
                    </div>
                  )}

                  <div className="mt-1.5 pt-1.5 border-t border-gray-200/60 flex flex-col gap-1 text-[10px]">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-gray-500">Perubahan:</span>
                      {idx === 0 ? (
                        <span className="text-gray-400 font-medium">–</span>
                      ) : delta > 0 ? (
                        <span className="font-bold text-emerald-600 flex items-center gap-0.5">
                          <TrendingUp size={10} /> +{delta}
                        </span>
                      ) : delta < 0 ? (
                        <span className="font-bold text-rose-600 flex items-center gap-0.5">
                          <TrendingDown size={10} /> {delta}
                        </span>
                      ) : (
                        <span className="font-medium text-gray-500">Tetap (0)</span>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-1">
                      <span className="text-gray-500">Jemaat Baru:</span>
                      <span className={`font-bold ${newCount > 0 ? 'text-blue-600 bg-blue-100/70 px-1 rounded' : 'text-gray-400'}`}>
                        +{newCount}
                      </span>
                    </div>

                    {canEdit && item.dateStr && (
                      <div className="pt-1.5 mt-0.5 border-t border-gray-200/50 flex items-center justify-end gap-1 flex-wrap" onClick={e => e.stopPropagation()}>
                        {onSelectDate && (
                          <button
                            type="button"
                            onClick={() => onSelectDate(item.dateStr!, item.slot)}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-semibold text-[10px] cursor-pointer"
                            title={`Revisi absensi ${item.label}`}
                          >
                            <Edit size={10} /> Revisi
                          </button>
                        )}
                        {item.hadir > 0 && item.sessionId && onDeleteSession && (
                          <button
                            type="button"
                            onClick={() => onDeleteSession(item.sessionId, item.dateStr!, item.label)}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-600 font-semibold text-[10px] cursor-pointer"
                            title={`Hapus data absensi ${item.label}`}
                          >
                            <Trash2 size={10} /> Hapus
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* ─── Daftar Status Jemaat (Laporan Absensi + Dropdown Filter) ─── */}
      <div className={`border rounded-2xl p-4 sm:p-5 shadow-xs ${
        reportStatusFilter === 'hadir_hari_h'
          ? 'bg-emerald-50/70 border-emerald-200'
          : reportStatusFilter === 'tidak_aktif'
          ? 'bg-slate-50 border-slate-200'
          : 'bg-amber-50 border-amber-200'
      }`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
          <div className="flex items-center gap-2.5">
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 ${
              reportStatusFilter === 'hadir_hari_h'
                ? 'bg-emerald-100 text-emerald-700'
                : reportStatusFilter === 'tidak_aktif'
                ? 'bg-slate-200 text-slate-700'
                : 'bg-amber-100 text-amber-700'
            }`}>
              <AlertTriangle size={18} />
            </div>
            <div>
              <p className={`text-sm font-bold ${
                reportStatusFilter === 'hadir_hari_h'
                  ? 'text-emerald-900'
                  : reportStatusFilter === 'tidak_aktif'
                  ? 'text-slate-900'
                  : 'text-amber-900'
              }`}>
                {reportStatusFilter === 'absen_hari_h' && `Jemaat Aktif Absen Hari H (${statusFilteredList.length} orang)`}
                {reportStatusFilter === 'jarang_aktif' && `Jemaat Jarang Aktif (${statusFilteredList.length} orang)`}
                {reportStatusFilter === 'hadir_hari_h' && `Jemaat Aktif Hadir Hari H (${statusFilteredList.length} orang)`}
                {reportStatusFilter === 'tidak_aktif' && `Jemaat Tidak Aktif / Visitor (${statusFilteredList.length} orang)`}
              </p>
              <p className={`text-xs ${
                reportStatusFilter === 'hadir_hari_h'
                  ? 'text-emerald-700'
                  : reportStatusFilter === 'tidak_aktif'
                  ? 'text-slate-600'
                  : 'text-amber-700'
              }`}>
                {reportStatusFilter === 'absen_hari_h' && (
                  latestGeneralDate
                    ? `Jemaat aktif Ibadah Umum yang tidak hadir pada ${latestGeneralDate} (${hariHSessionFilter === 'pagi' ? 'Sesi Pagi' : hariHSessionFilter === 'sore' ? 'Sesi Sore' : hasLatestSplitSessions ? 'Pagi & Sore' : 'Ibadah Umum'}).`
                    : 'Jemaat aktif Ibadah Umum yang belum hadir pada sesi terbaru.'
                )}
                {reportStatusFilter === 'jarang_aktif' && 'Jemaat aktif Ibadah Umum yang tidak hadir 3 minggu berturut-turut.'}
                {reportStatusFilter === 'hadir_hari_h' && (
                  latestGeneralDate
                    ? `Jemaat aktif Ibadah Umum yang hadir pada ${latestGeneralDate} (${hariHSessionFilter === 'pagi' ? 'Sesi Pagi' : hariHSessionFilter === 'sore' ? 'Sesi Sore' : hasLatestSplitSessions ? 'Pagi &/atau Sore' : 'Ibadah Umum'}).`
                    : 'Jemaat aktif Ibadah Umum yang hadir pada sesi terbaru.'
                )}
                {reportStatusFilter === 'tidak_aktif' && 'Daftar jemaat berstatus tidak aktif atau visitor (tidak masuk hitungan absensi rutin).'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {hasLatestSplitSessions && (reportStatusFilter === 'absen_hari_h' || reportStatusFilter === 'hadir_hari_h') && (
              <div className="flex bg-white border border-gray-200 rounded-xl p-0.5 text-[11px] font-bold">
                {(['all', 'pagi', 'sore'] as const).map(sOpt => (
                  <button
                    key={sOpt}
                    type="button"
                    onClick={() => setHariHSessionFilter(sOpt)}
                    className={`px-2.5 py-1.5 rounded-lg transition-all cursor-pointer ${
                      hariHSessionFilter === sOpt
                        ? 'bg-blue-600 text-white shadow-2xs'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    {sOpt === 'all' ? 'Pagi & Sore' : sOpt === 'pagi' ? 'Pagi' : 'Sore'}
                  </button>
                ))}
              </div>
            )}

            {/* Dropdown Filter Lengkap */}
            <select
              value={reportStatusFilter}
              onChange={e => setReportStatusFilter(e.target.value as any)}
              className="px-3 py-2 text-xs font-bold bg-white border border-gray-300 rounded-xl text-gray-800 shadow-2xs focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
            >
              <option value="absen_hari_h">Jemaat Absen (Hari H - Aktif IR)</option>
              <option value="hadir_hari_h">Jemaat Hadir (Hari H - Aktif IR)</option>
              <option value="jarang_aktif">Jemaat Jarang Aktif (3x Absen)</option>
              <option value="tidak_aktif">Jemaat Tidak Aktif / Visitor</option>
            </select>
          </div>
        </div>

        {statusFilteredList.length === 0 ? (
          <div className="py-6 text-center text-xs text-gray-500 bg-white/70 rounded-xl border border-dashed border-gray-200">
            Tidak ada jemaat pada kategori ini.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-80 overflow-y-auto pr-1">
            {statusFilteredList.map(m => {
              const cleanPhone = (m.phone || '').replace(/[^0-9]/g, '');
              let waNumber = cleanPhone;
              if (waNumber.startsWith('0')) {
                waNumber = '62' + waNumber.slice(1);
              }
              const waText = encodeURIComponent(
                `Shalom ${m.name}, salam kasih dari gereja GBI Jeltim. Kami rindu menyapa dan menanyakan kabar Bpk/Ibu/Sdr. Semoga selalu dalam lindungan dan berkat Tuhan.`
              );
              const showPhoto = Boolean(m.photoUrl) && !brokenPhotoIds.has(m.id);

              return (
                <div key={m.id} className="flex flex-col justify-between rounded-xl bg-white border border-amber-200/70 p-3 shadow-xs hover:border-amber-400 transition-colors">
                  <div className="flex items-start gap-2.5 min-w-0 mb-2">
                    {showPhoto ? (
                      <img
                        src={m.photoUrl}
                        alt={m.name}
                        onError={() => {
                          setBrokenPhotoIds(prev => {
                            const next = new Set(prev);
                            next.add(m.id);
                            return next;
                          });
                        }}
                        className="w-9 h-9 rounded-full object-cover border border-amber-300 flex-shrink-0"
                      />
                    ) : (
                      <span className="w-9 h-9 rounded-full bg-amber-100 text-amber-800 flex items-center justify-center font-bold text-xs flex-shrink-0">
                        {m.name.slice(0, 2).toUpperCase()}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-gray-900 truncate" title={m.name}>
                        {m.name}
                      </p>
                      <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                        {m.pksName ? (
                          <span className="inline-block text-[10px] bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded font-medium">
                            PKS: {m.pksName}
                          </span>
                        ) : (
                          <span className="inline-block text-[10px] bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded">
                            Non-PKS
                          </span>
                        )}
                        {reportStatusFilter === 'absen_hari_h' && (
                          <span className="text-[10px] text-amber-700 font-semibold bg-amber-50 px-1.5 py-0.5 rounded">
                            Absen Hari H
                          </span>
                        )}
                        {reportStatusFilter === 'jarang_aktif' && (
                          <span className="text-[10px] text-amber-700 font-semibold bg-amber-50 px-1.5 py-0.5 rounded">
                            3x Berturut Absen
                          </span>
                        )}
                        {reportStatusFilter === 'hadir_hari_h' && (() => {
                          const inPagi = latestPagiSet.has(m.id);
                          const inSore = latestSoreSet.has(m.id);
                          if (hasLatestSplitSessions && inPagi && inSore) {
                            return (
                              <span className="text-[10px] text-emerald-800 font-bold bg-emerald-100 px-1.5 py-0.5 rounded">
                                Pagi &amp; Sore (2x)
                              </span>
                            );
                          }
                          if (hasLatestSplitSessions && inPagi) {
                            return (
                              <span className="text-[10px] text-amber-800 font-semibold bg-amber-100/80 px-1.5 py-0.5 rounded">
                                Hadir Pagi
                              </span>
                            );
                          }
                          if (hasLatestSplitSessions && inSore) {
                            return (
                              <span className="text-[10px] text-indigo-800 font-semibold bg-indigo-100/80 px-1.5 py-0.5 rounded">
                                Hadir Sore
                              </span>
                            );
                          }
                          return (
                            <span className="text-[10px] text-emerald-700 font-semibold bg-emerald-50 px-1.5 py-0.5 rounded">
                              Hadir
                            </span>
                          );
                        })()}
                        {reportStatusFilter === 'tidak_aktif' && (
                          <span className="text-[10px] text-red-700 font-semibold bg-red-50 px-1.5 py-0.5 rounded">
                            {m.status === 'visitor' || m.status === 'visitors' ? 'Visitor' : 'Tidak Aktif'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-gray-100 flex items-center justify-between gap-1 text-[11px]">
                    <div className="truncate text-gray-600 font-medium">
                      {m.phone ? (
                        <a href={`tel:${m.phone}`} className="hover:text-blue-600 flex items-center gap-1">
                          <Phone size={11} className="text-gray-400" />
                          <span>{m.phone}</span>
                        </a>
                      ) : (
                        <span className="text-gray-400 italic">No HP belum ada</span>
                      )}
                    </div>
                    {waNumber && (
                      <a
                        href={`https://wa.me/${waNumber}?text=${waText}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg font-semibold transition-colors flex-shrink-0 cursor-pointer"
                        title="Hubungi via WhatsApp"
                      >
                        <MessageCircle size={12} className="text-emerald-600" />
                        <span>Chat WA</span>
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Search */}
      <div className="relative max-w-xs">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Cari nama..."
          className="w-full pl-9 pr-4 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white" />
      </div>

      {/* Summary stats */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-blue-50 border border-blue-100 rounded-xl p-4 text-center">
          <div className="text-2xl font-bold text-blue-700">{relevantSessions.length}</div>
          <div className="text-xs text-blue-600 mt-1">Sesi Tersimpan</div>
        </div>
        <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-4 text-center">
          <div className="text-2xl font-bold text-emerald-700">{avgWeeklyAttendance}</div>
          <div className="text-xs text-emerald-600 mt-1">Rata-rata Hadir/Minggu</div>
        </div>
        <div className="bg-purple-50 border border-purple-100 rounded-xl p-4 text-center">
          <div className="text-2xl font-bold text-purple-700">
            {relevantSessions.reduce((s, sess) => s + (sess.presentIds?.length || 0), 0)}
          </div>
          <div className="text-xs text-purple-600 mt-1">Total Kehadiran</div>
          {reportSessionScope === 'all' && relevantSessions.some(s => getSessionSlot(s) === 'sore') && (
            <div className="text-[10px] text-purple-700/80 font-semibold mt-1">
              Pagi: {relevantSessions.filter(s => getSessionSlot(s) !== 'sore').reduce((a, b) => a + (b.presentIds?.length || 0), 0)} · Sore: {relevantSessions.filter(s => getSessionSlot(s) === 'sore').reduce((a, b) => a + (b.presentIds?.length || 0), 0)}
            </div>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="hidden md:block overflow-x-auto rounded-2xl border border-gray-200 shadow-sm bg-white">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200">
              <th className="sticky left-0 bg-gray-50 px-4 py-3 text-left text-xs font-semibold text-gray-500 w-10">No</th>
              <th className="sticky left-10 bg-gray-50 px-4 py-3 text-left text-xs font-semibold text-gray-500 min-w-40">Nama</th>
              {sessionCols.map(col => {
                const hasSession = Boolean(col.session && (col.session.presentIds || []).length > 0);
                const targetSlot: WorshipSessionSlot = col.slot === 'sore' ? 'sore' : 'pagi';
                const colTitle = col.slotBadge ? `${col.date} (${col.slotBadge})` : col.date;
                return (
                  <th key={col.key} className="px-3 py-3 text-center text-xs font-semibold text-gray-500 min-w-20">
                    <div className="flex flex-col items-center gap-1">
                      <div>{col.date.slice(5, 7)}/{col.date.slice(8)}</div>
                      {col.slotBadge && (
                        <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                          col.slot === 'pagi'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-indigo-100 text-indigo-800'
                        }`}>
                          {col.slotBadge}
                        </span>
                      )}
                      {view === 'yearly' && <div className="text-[10px] text-gray-400">{col.date.slice(0, 4)}</div>}
                      {canEdit && (
                        <div className="flex items-center gap-1 mt-0.5">
                          {onSelectDate && (
                            <button
                              type="button"
                              onClick={() => onSelectDate(col.date, targetSlot)}
                              className="px-1.5 py-0.5 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-700 transition-colors cursor-pointer flex items-center gap-0.5 text-[10px] font-semibold"
                              title={`Buka & Edit Absensi ${colTitle}`}
                            >
                              <Edit size={10} />
                              <span className="hidden xl:inline">Edit</span>
                            </button>
                          )}
                          {hasSession && onDeleteSession && (
                            <button
                              type="button"
                              onClick={() => onDeleteSession(col.session!.id, col.date, col.slotBadge || 'Ibadah Umum')}
                              className="p-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-600 transition-colors cursor-pointer"
                              title={`Hapus data absensi ${colTitle}`}
                            >
                              <Trash2 size={11} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </th>
                );
              })}
              <th className="px-4 py-3 text-center text-xs font-bold text-blue-700 min-w-14">Total</th>
            </tr>
          </thead>
          <tbody>
            {filteredMembers.length === 0 ? (
              <tr><td colSpan={sessionCols.length + 3} className="py-12 text-center text-gray-400">Belum ada data</td></tr>
            ) : (
              filteredMembers.map((m, i) => {
                const total = totalByMember(m.id);
                const pct = sessionCols.length > 0 ? total / sessionCols.length : 0;
                return (
                  <tr key={m.id} className={`border-b border-gray-50 hover:bg-gray-50 ${i % 2 === 0 ? '' : 'bg-gray-50/30'}`}>
                    <td className="sticky left-0 bg-inherit px-4 py-3 text-gray-400 text-xs">{i + 1}</td>
                    <td className="sticky left-10 bg-inherit px-4 py-3 font-medium text-gray-900">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span>{m.name}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedMemberForInfo(m);
                          }}
                          className="p-1 rounded-full text-gray-400 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                          title="Lihat detail singkat jemaat"
                        >
                          <Info size={14} />
                        </button>
                        <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold border ${STATUS_STYLE[m.status || 'active'] || STATUS_STYLE.active}`}>
                          {STATUS_LABEL[m.status || 'active'] || m.status || 'Aktif'}
                        </span>
                        {pct < 0.5 && sessionCols.length >= 2 && (
                          <span title="Jarang hadir"><TrendingDown size={13} className="text-amber-500" /></span>
                        )}
                      </div>
                    </td>
                    {sessionCols.map(col => {
                      const hadir = getColPresentIds(col).includes(m.id);
                      return (
                        <td key={col.key} className="px-3 py-3 text-center">
                          {hadir
                            ? <span className="text-emerald-600 font-bold">✓</span>
                            : <span className="text-gray-300">–</span>}
                        </td>
                      );
                    })}
                    <td className="px-4 py-3 text-center font-bold text-blue-700">
                      <span className={total >= 2 && view === 'weekly' ? 'inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-extrabold' : ''}>
                        {total}
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
          {sessionCols.length > 0 && (
            <tfoot>
              <tr className="bg-gray-100 border-t-2 border-gray-200">
                <td className="px-4 py-3" />
                <td className="px-4 py-3 text-xs font-bold text-gray-700">TOTAL HADIR</td>
                {sessionCols.map(col => (
                  <td key={col.key} className="px-3 py-3 text-center text-xs font-bold text-emerald-700">
                    {totalByCol(col)}
                  </td>
                ))}
                <td className="px-4 py-3 text-center text-xs font-bold text-blue-700">
                  {relevantSessions.reduce((s, sess) => s + (sess.presentIds?.length || 0), 0)}
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* Mobile Table */}
      <div className="md:hidden space-y-2">
        {filteredMembers.length === 0 ? <div className="text-center text-sm text-gray-400 py-8">Belum ada data</div> : filteredMembers.map(m => {
          const total = totalByMember(m.id);
          return <article key={m.id} className="bg-white border border-gray-200 rounded-xl p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-1.5 flex-wrap">
                <p className="font-semibold text-sm text-gray-900 break-words">{m.name}</p>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedMemberForInfo(m);
                  }}
                  className="p-1 rounded-full text-gray-400 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                  title="Lihat detail singkat jemaat"
                >
                  <Info size={14} />
                </button>
                <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold border ${STATUS_STYLE[m.status || 'active'] || STATUS_STYLE.active}`}>
                  {STATUS_LABEL[m.status || 'active'] || m.status || 'Aktif'}
                </span>
              </div>
              <span className={`text-sm font-bold flex-shrink-0 ${total >= 2 && view === 'weekly' ? 'px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs' : 'text-blue-700'}`}>
                {total} hadir
              </span>
            </div>
            <div className="flex gap-2 mt-2 overflow-x-auto pb-1">
              {sessionCols.map(col => {
                const hadir = getColPresentIds(col).includes(m.id);
                return (
                  <div key={col.key} className="min-w-16 text-center rounded-lg bg-gray-50 px-2 py-1.5">
                    <p className="text-[10px] text-gray-400 leading-tight">{col.date.slice(5)}</p>
                    {col.slotBadge && (
                      <p className={`text-[9px] font-bold ${col.slot === 'pagi' ? 'text-amber-700' : 'text-indigo-700'}`}>
                        {col.slotBadge}
                      </p>
                    )}
                    <p className={hadir ? 'text-emerald-600 font-bold' : 'text-gray-300'}>{hadir ? '✓' : '–'}</p>
                  </div>
                );
              })}
            </div>
          </article>;
        })}
      </div>

      {/* Quick Info Modal */}
      <MemberQuickInfoModal
        member={selectedMemberForInfo}
        onClose={() => setSelectedMemberForInfo(null)}
      />

      {/* Calendar Picker Modal */}
      <CalendarModal
        isOpen={calendarOpen}
        onClose={() => setCalendarOpen(false)}
        selectedDate={selectedDate}
        onSelectDate={date => {
          setSelectedDate(date);
          const parts = date.split('-').map(Number);
          setYear(parts[0]);
          setMonth(parts[1]);
        }}
        sessions={sessions}
      />
    </div>
  );
}

// ─── Main Component ──────────────────────────────────────────────────────────
export default function AttendanceManagement() {
  const { user } = useAuth();
  const [tab, setTab] = useState<'input' | 'report'>('input');
  const [members, setMembers] = useState<Member[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const todayStr = useMemo(() => fmt(new Date()), []);
  const [selectedDate, setSelectedDate] = useState(todayStr);
  const [selectedSlot, setSelectedSlot] = useState<WorshipSessionSlot>('pagi');
  // Track which session was unlocked for editing via Laporan tab
  const [unlockedSessionId, setUnlockedSessionId] = useState<string | null>(null);

  const isSuperAdmin = user?.role === 'super_admin';
  const canEdit = isSuperAdmin || user?.permissions?.editAbsensi || user?.permissions?.editAbsen || user?.permissions?.manageAbsensi || false;

  const [refreshing, setRefreshing] = useState(false);

  const loadData = async (silent = false) => {
    try {
      if (!silent && members.length === 0) setLoading(true);
      else if (!silent) setRefreshing(true);
      const [{ data: d1 }, { data: d2 }, { data: komselRows }, { data: sessData }] = await Promise.all([
        supabaseAdmin.from(KV).select('key,value').like('key', 'congregation:member:%'),
        supabaseAdmin.from(KV).select('key,value').like('key', 'member:%'),
        supabaseAdmin.from(KV).select('key,value').like('key', 'komsel:%'),
        supabaseAdmin.from(KV).select('key,value').like('key', 'attendance_session:%'),
      ]);

      // Build map of komsel by ID and by PKS Name
      const komselById = new Map<string, any>();
      for (const r of komselRows || []) {
        const v = r.value as any;
        if (v && v.id) {
          komselById.set(v.id, v);
          if (v.pksName) komselById.set(v.pksName.toLowerCase().trim(), v);
          if (v.name) komselById.set(v.name.toLowerCase().trim(), v);
        }
      }

      // Merge members: congregation:member:% takes priority over legacy member:%
      const byId = new Map<string, Member>();
      const allRows = [...(d2 || []), ...(d1 || [])]; // d1 last so it overrides d2
      for (const r of allRows) {
        const m = toMember(r);
        if (m) {
          byId.set(m.id, m);
        }
      }

      const memberList: Member[] = Array.from(byId.values()).map(m => {
        // Resolve PKS Name if member has komselId but missing pksName
        if (!m.pksName && m.komselId && komselById.has(m.komselId)) {
          const k = komselById.get(m.komselId);
          return { ...m, pksName: k.pksName || k.name };
        }
        return m;
      });

      memberList.sort((a, b) => a.name.localeCompare(b.name, 'id'));
      setMembers(memberList);

      const sessionList: Session[] = (sessData || [])
        .map((r: any) => r.value as Session)
        .filter((s: any) => s?.id);
      setSessions(sessionList);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => { loadData(); }, []);

  // Poll in the background every 15 seconds to sync data if another user enters attendance
  useAutoRefresh(() => {
    loadData(true);
  }, 15_000);

  if (loading && members.length === 0) {
    return (
      <div className="flex items-center justify-center py-20 text-gray-400">
        <Loader2 size={28} className="animate-spin mr-3" /> Memuat data...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-xl font-bold text-gray-900">Absensi Jemaat</h2>
            <button
              type="button"
              onClick={() => loadData(false)}
              disabled={refreshing}
              className="p-1.5 rounded-lg text-gray-400 hover:text-blue-600 hover:bg-blue-50 transition-colors"
              title="Sinkronkan & Segarkan Data Terbaru"
            >
              <RefreshCw size={15} className={refreshing ? 'animate-spin text-blue-600' : ''} />
            </button>
          </div>
          <p className="text-sm text-gray-500 mt-1">Catat kehadiran dan lihat laporan per minggu / bulan / tahun</p>
        </div>
        <div className="flex bg-gray-100 rounded-xl p-1 self-start">
          <button onClick={() => setTab('input')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all cursor-pointer ${tab === 'input' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
            <ClipboardList size={16} /> Input Absensi
          </button>
          <button onClick={() => setTab('report')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all cursor-pointer ${tab === 'report' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
            <BarChart3 size={16} /> Laporan
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">{error}</div>
      )}

      {!canEdit && tab === 'input' && (
        <div className="bg-blue-50 border border-blue-200 text-blue-700 px-4 py-3 rounded-xl text-sm">
          Anda hanya memiliki akses <strong>view-only</strong>. Hubungi Super Admin untuk akses edit.
        </div>
      )}

      {members.length === 0 && !loading && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex items-center gap-2 text-amber-700 text-sm">
          <Users size={16} /> Belum ada data jemaat. Tambahkan jemaat di menu "Data Jemaat" terlebih dahulu.
        </div>
      )}

      {tab === 'input' ? (
        <DailyInput
          members={members}
          sessions={sessions}
          setSessions={setSessions}
          onSessionSaved={() => loadData(true)}
          canEdit={canEdit}
          date={selectedDate}
          setDate={setSelectedDate}
          sessionSlot={selectedSlot}
          setSessionSlot={setSelectedSlot}
          onGoToReport={() => setTab('report')}
          unlockedSessionId={unlockedSessionId}
          onUnlockSession={(sid) => setUnlockedSessionId(sid)}
          onLockSession={() => setUnlockedSessionId(null)}
        />
      ) : (
        <ReportSummary
          members={members}
          sessions={sessions}
          canEdit={canEdit}
          onSelectDate={(date, slot = 'pagi') => {
            const matched = findSessionForDateAndSlot(sessions, date, slot);
            const targetSessionId = matched?.id || getDefaultSessionId(date, slot);
            setSelectedDate(date);
            setSelectedSlot(slot);
            setUnlockedSessionId(targetSessionId);
            setTab('input');
          }}
          onDeleteSession={async (sessionId, date, label) => {
            if (!canEdit) return;
            const confirmMsg = `Hapus data absensi ${SERVICE_TYPE} (${label}) untuk tanggal ${date}?\nCentang kehadiran pada sesi ini akan dibersihkan dari database (sesi lain pada tanggal yang sama tidak ikut terhapus).`;
            if (!window.confirm(confirmMsg)) return;

            try {
              const key = `attendance_session:${sessionId}`;
              await supabaseAdmin.from(KV).delete().eq('key', key);

              await trackActivity(
                'RESET_ATTENDANCE',
                'Absensi',
                `Menghapus data absensi ${SERVICE_TYPE} (${label}) tanggal ${date}`
              );

              setSessions(prev => prev.filter(s => s.id !== sessionId));
              loadData(true);
            } catch (err: any) {
              alert(`Gagal menghapus absensi: ${err.message || 'Terjadi kesalahan'}`);
            }
          }}
        />
      )}
    </div>
  );
}
