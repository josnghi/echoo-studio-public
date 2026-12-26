/**
 * How often the Studio and Job Center re-read while at least one job is still moving.
 *
 * Both surfaces share one policy so a job does not appear fresher in one place than the other.
 */
export const STUDIO_JOB_POLL_MILLISECONDS = 4_000;

/**
 * How long a surface watches moving jobs before it stops and tells the person.
 *
 * This is longer than the live-attempt deadline. It bounds the read loop without inventing a job
 * state; the last state read from the control plane remains on screen.
 */
export const STUDIO_JOB_WATCH_DEADLINE_MILLISECONDS = 25 * 60 * 1000;
