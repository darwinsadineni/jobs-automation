import { autoapplyAnalytics } from "@/lib/autoapply/analytics";
import { ApplicationAnalytics } from "@/components/autoapply/application-analytics";

export const dynamic = "force-dynamic";

export default function ApplicationAnalyticsPage() {
  return <ApplicationAnalytics a={autoapplyAnalytics()} />;
}
