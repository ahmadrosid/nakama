import type {
  AddOrgMemberRequest,
  CreateTeamRequest,
  InviteOrgMemberRequest,
  PublishOrgSharedResourceRequest,
  SaveOrgRoleRequest,
  UpdateOrgMemberRequest,
} from "@nakama/core/contract";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { client } from "@/lib/client";
import { invalidateQueries } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";

function orgMembersQueryOptions(orgId: string) {
  return queryOptions({
    queryFn: () => client.listOrgMembers(orgId),
    queryKey: queryKeys.orgMembers(orgId),
  });
}

export function useOrganizationOverview(
  orgId: string | null,
  parentOrgId: string | null
) {
  return useQuery({
    enabled: Boolean(orgId),
    queryFn: () => client.getOrganizationOverview(orgId ?? ""),
    queryKey: queryKeys.organizationOverview(
      parentOrgId ?? orgId ?? "",
      orgId ?? ""
    ),
  });
}

export function useOrgUsageSummary(orgId: string | null) {
  return useQuery({
    enabled: Boolean(orgId),
    queryFn: () => client.getOrganizationUsageSummary(orgId ?? ""),
    queryKey: ["orgUsageSummary", orgId] as const,
    retry: false,
  });
}

export function useOrgMembers(orgId: string | null) {
  return useQuery({
    ...orgMembersQueryOptions(orgId ?? ""),
    enabled: Boolean(orgId),
  });
}

export function useParentOrgMembers(orgId: string, enabled: boolean) {
  return useQuery({
    enabled,
    queryFn: () => client.listParentOrgMembers(orgId),
    queryKey: queryKeys.orgParentMembers(orgId),
  });
}

export function useCreateTeam(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: CreateTeamRequest) =>
      client.createTeam(orgId, request),
    onSuccess: () =>
      invalidateQueries(
        queryClient,
        queryKeys.organizationOverview(orgId, orgId)
      ),
  });
}

export function useOrgPublicationMutation(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (
      request:
        | { action: "publish"; resource: PublishOrgSharedResourceRequest }
        | { action: "unpublish"; publicationId: string }
    ) => {
      if (request.action === "unpublish") {
        await client.unpublishOrgSharedResource(orgId, request.publicationId);

        return;
      }

      return await client.publishOrgSharedResource(orgId, request.resource);
    },
    onSuccess: () =>
      invalidateQueries(
        queryClient,
        ["organizationOverview", orgId],
        ["organizationPublicationCatalog", orgId],
        ["knowledgeBase"],
        queryKeys.skills.all,
        queryKeys.tools.all,
        queryKeys.models,
        queryKeys.profiles.all
      ),
  });
}

function invalidateOrgMembers(
  queryClient: ReturnType<typeof useQueryClient>,
  orgId: string
) {
  return invalidateQueries(queryClient, queryKeys.orgMembers(orgId), [
    "organizationOverview",
  ]);
}

/** A parent's roles and people also show in its teams, so those reload too. */
function invalidateAllOrgMembers(
  queryClient: ReturnType<typeof useQueryClient>
) {
  return invalidateQueries(
    queryClient,
    ["orgMembers"],
    ["organizationOverview"]
  );
}

export function useOrgInvites(orgId: string | null) {
  return useQuery({
    enabled: Boolean(orgId),
    queryFn: () => client.listOrgInvites(orgId ?? ""),
    queryKey: queryKeys.orgInvites(orgId ?? ""),
  });
}

export function useOrgJoinRequests(orgId: string) {
  return useQuery({
    queryFn: () => client.listOrgJoinRequests(orgId),
    queryKey: queryKeys.orgJoinRequests(orgId),
  });
}

export function useOrgRoles(orgId: string | null) {
  return useQuery({
    enabled: Boolean(orgId),
    queryFn: () => client.listOrgRoles(orgId ?? ""),
    queryKey: queryKeys.orgRoles(orgId ?? ""),
  });
}

/** Creates the role when there is no `roleId`. */
export function useSaveOrgRole(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      request,
      roleId,
    }: {
      request: SaveOrgRoleRequest;
      roleId?: string;
    }) =>
      roleId
        ? client.updateOrgRole(orgId, roleId, request)
        : client.createOrgRole(orgId, request),
    onSuccess: () => invalidateAllOrgMembers(queryClient),
  });
}

/** One key covers the install, so the roles of every organization reload. */
export function useSaveLicense() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (key: string) => client.saveLicense({ key }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["orgMembers"] }),
  });
}

export function useDeleteOrgRole(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (roleId: string) => client.deleteOrgRole(orgId, roleId),
    // Also after a 409: someone may have just been given the role
    onSettled: () => invalidateAllOrgMembers(queryClient),
  });
}

export function useReviewOrgJoinRequest(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ approve, userId }: { approve: boolean; userId: string }) =>
      approve
        ? client.approveOrgJoinRequest(orgId, userId)
        : client.rejectOrgJoinRequest(orgId, userId),
    // Also after a 404: another admin may have decided first
    onSettled: () => invalidateOrgMembers(queryClient, orgId),
  });
}

export function useRevokeOrgInvite(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (inviteId: string) => client.revokeOrgInvite(orgId, inviteId),
    onSuccess: () => invalidateOrgMembers(queryClient, orgId),
  });
}

export function useInviteOrgMember(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: InviteOrgMemberRequest) =>
      client.inviteOrgMember(orgId, request),
    onSuccess: () => invalidateOrgMembers(queryClient, orgId),
  });
}

export function useAddOrgMember(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: AddOrgMemberRequest) =>
      client.addOrgMember(orgId, request),
    onSuccess: () => invalidateOrgMembers(queryClient, orgId),
  });
}

export function useUpdateOrgMember(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      userId,
      request,
    }: {
      userId: string;
      request: UpdateOrgMemberRequest;
    }) => client.updateOrgMember(orgId, userId, request),
    onSuccess: () => invalidateAllOrgMembers(queryClient),
  });
}

/** Disabling is install-wide and needs a platform admin, like the route. */
export function useSetOrgMemberDisabled(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ disabled, userId }: { disabled: boolean; userId: string }) =>
      client.setPlatformOrgMemberDisabled(orgId, userId, disabled),
    onSuccess: () => invalidateOrgMembers(queryClient, orgId),
  });
}

export function useRemoveOrgMember(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (userId: string) => client.removeOrgMember(orgId, userId),
    onSuccess: () => invalidateAllOrgMembers(queryClient),
  });
}
