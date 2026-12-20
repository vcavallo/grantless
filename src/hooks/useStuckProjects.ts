import { useApplicantCurationLists } from '@/hooks/useApplicantCurationLists';
import { useTaskProposals } from '@/hooks/useCatallax';
import { isAwaitingFullResult } from '@/lib/relayQuery';
import { findStuckProjects, vouchedApplicantPubkeys, type StuckProjects } from '@/lib/grantless';

/**
 * Compose the operator panel's two diagnostics over the data the browse already
 * fetches: all crowdfunding tasks (active relay set) and the applicant curation
 * lists. Returns the stuck-project buckets plus a loading flag. Pure detection
 * lives in `findStuckProjects` — this hook is just the data wiring.
 */
export function useStuckProjects(): StuckProjects & { isLoading: boolean } {
  const tasksQuery = useTaskProposals();
  const { data: tasks = [] } = tasksQuery;
  const { lists, status, isPartial } = useApplicantCurationLists();

  const vouched = vouchedApplicantPubkeys(lists);
  const { unvouched, arbiterless } = findStuckProjects(tasks, vouched);

  return { unvouched, arbiterless, isLoading: isAwaitingFullResult(tasksQuery) || isPartial || status === 'loading' };
}
