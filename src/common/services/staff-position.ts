import type { PrismaService } from '../../prisma/prisma.service';

export function normalizeStaffNameKey(staffName: string | null | undefined): string {
  return (staffName ?? '').trim().toLowerCase();
}

/**
 * Batch-resolve `Employee.position` (`ຕຳແໜ່ງ / ພະແນກ`) for a page of orders
 * keyed by normalized `staffName`, preferring active non-deleted employees.
 */
export async function resolveStaffPositions(
  prisma: PrismaService,
  staffNames: Array<string | null | undefined>,
): Promise<Map<string, string | null>> {
  const uniqueByKey = new Map<string, string>();
  for (const raw of staffNames) {
    const trimmed = (raw ?? '').trim();
    const key = trimmed.toLowerCase();
    if (trimmed && !uniqueByKey.has(key)) {
      uniqueByKey.set(key, trimmed);
    }
  }

  const result = new Map<string, string | null>();
  if (uniqueByKey.size === 0) return result;

  const employees = await prisma.employee.findMany({
    where: {
      fullName: {
        in: Array.from(uniqueByKey.values()),
        mode: 'insensitive',
      },
    },
    select: {
      fullName: true,
      position: true,
      isActive: true,
      deletedAt: true,
      updatedAt: true,
    },
  });

  employees.sort((a, b) => {
    const aDeleted = a.deletedAt ? 1 : 0;
    const bDeleted = b.deletedAt ? 1 : 0;
    if (aDeleted !== bDeleted) return aDeleted - bDeleted;
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return b.updatedAt.getTime() - a.updatedAt.getTime();
  });

  for (const emp of employees) {
    const key = normalizeStaffNameKey(emp.fullName);
    if (key && !result.has(key)) {
      result.set(key, emp.position?.trim() || null);
    }
  }

  return result;
}
