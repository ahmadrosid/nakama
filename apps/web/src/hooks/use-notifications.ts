import { useMemo } from "react";
import { useAuth } from "@/context/use-auth";
import { useAutomationsQuery } from "@/hooks/use-automations";
import { useOrgMemoryProposals } from "@/hooks/use-org-memory-proposals";
import { useSkillProposals } from "@/hooks/use-skill-proposals";
import { orgSkillProposalsPath, PAGE_PATHS } from "@/lib/navigation";
import { hasOrgPermission } from "@/lib/org-roles";

type NotificationKind =
  | "automation-run"
  | "org-memory-proposal"
  | "skill-proposal";

export interface NotificationItem {
  count: number;
  createdAt?: string;
  description: string;
  href: string;
  id: string;
  kind: NotificationKind;
  kindLabel: string;
  profileId?: string;
  title: string;
}

export function useNotifications(): {
  items: NotificationItem[];
  automationItems: NotificationItem[];
  orgMemoryItems: NotificationItem[];
  skillProposalItems: NotificationItem[];
  totalCount: number;
  isLoading: boolean;
} {
  const { activeOrg, isAuthenticated, isLoading: authLoading } = useAuth();
  const canReview = hasOrgPermission(activeOrg, "skills.review");
  const orgId = activeOrg?.id ?? null;

  const { data: automationsData, isLoading: automationsLoading } =
    useAutomationsQuery();

  const { data: proposalsData, isLoading: proposalsLoading } =
    useOrgMemoryProposals(canReview ? orgId : null, "pending", {
      refetchInterval: 60_000,
    });

  const { data: skillProposalsData, isLoading: skillProposalsLoading } =
    useSkillProposals(canReview ? orgId : null, {
      refetchInterval: 60_000,
      status: "pending",
    });

  const { items, automationItems, orgMemoryItems, skillProposalItems } =
    useMemo(() => {
      const automationItems: NotificationItem[] = [];
      const orgMemoryItems: NotificationItem[] = [];
      const skillProposalItems: NotificationItem[] = [];

      const automations = automationsData?.automations ?? [];

      const unreadByAutomationId =
        automationsData?.unread?.byAutomationId ?? {};

      for (const automation of automations) {
        const count = unreadByAutomationId[automation.id] ?? 0;

        if (count <= 0) {
          continue;
        }

        automationItems.push({
          count,
          createdAt: automation.lastRunAt ?? undefined,
          description:
            count === 1
              ? "1 unread automation run"
              : `${count} unread automation runs`,
          href: `${PAGE_PATHS.automations}?automation=${encodeURIComponent(automation.id)}`,
          id: `automation-${automation.id}`,
          kind: "automation-run",
          kindLabel: "Automation",
          profileId: automation.profileId,
          title: automation.name,
        });
      }

      for (const proposal of proposalsData?.proposals ?? []) {
        orgMemoryItems.push({
          count: 1,
          createdAt: proposal.createdAt,
          description: proposal.bullet,
          href: `${PAGE_PATHS.organization}?orgMemory=proposals`,
          id: `org-memory-${proposal.id}`,
          kind: "org-memory-proposal",
          kindLabel: "Org memory",
          title: "Memory proposal awaiting review",
        });
      }

      for (const proposal of skillProposalsData?.proposals ?? []) {
        skillProposalItems.push({
          count: 1,
          createdAt: proposal.createdAt,
          description: "Skill change awaiting admin approval",
          href: orgSkillProposalsPath(proposal.profileId),
          id: `skill-proposal-${proposal.id}`,
          kind: "skill-proposal",
          kindLabel: "Skill proposal",
          title: `${proposal.action} · ${proposal.skillName}`,
        });
      }

      return {
        automationItems,
        items: [...automationItems, ...orgMemoryItems, ...skillProposalItems],
        orgMemoryItems,
        skillProposalItems,
      };
    }, [
      automationsData,
      proposalsData?.proposals,
      skillProposalsData?.proposals,
    ]);

  const totalCount = items.reduce((sum, item) => sum + item.count, 0);

  const isLoading =
    authLoading ||
    !isAuthenticated ||
    automationsLoading ||
    (canReview && (proposalsLoading || skillProposalsLoading));

  // oxlint-disable-next-line anti-slop/no-known-value-widening -- This public result intentionally keeps its documented broad return contract.
  return {
    automationItems,
    isLoading,
    items,
    orgMemoryItems,
    skillProposalItems,
    totalCount,
  };
}
