import { createRscTrpcContext } from "./rsc-context";
import { downloadsRouter } from "./router/widgets/downloads";

export const getDownloadJobsAndStatusesAsync = async (input: {
  integrationIds: string[];
  limitPerIntegration: number;
}) => {
  const caller = downloadsRouter.createCaller(await createRscTrpcContext());
  return await caller.getJobsAndStatuses(input);
};
