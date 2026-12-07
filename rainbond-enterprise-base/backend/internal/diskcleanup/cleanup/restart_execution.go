package cleanup

// originalExecutionTask resolves an already accepted execution using its durable
// idempotency index. A plan may have expired; no new authorization or deletion is
// inferred from queue state alone.
func (e *Engine) originalExecutionTask(job Job, key string) (Task, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if key == "" || job.Principal.Actor == "" || job.Principal.Enterprise == "" || job.Principal.Region != job.Cluster {
		return Task{}, false
	}
	requestKey := job.Principal.Enterprise + ":" + job.Principal.Actor + ":" + job.Cluster + ":" + key
	id, ok := e.state.Requests[requestKey]
	if !ok {
		return Task{}, false
	}
	task, ok := e.state.Tasks[id]
	if !ok || task.ID != id || task.Cluster != job.Cluster || task.PlanID != job.PlanID || task.PlanHash != job.PlanHash || task.Principal != job.Principal || (job.TaskID != "" && job.TaskID != id) {
		return Task{}, false
	}
	return e.publicTask(task), true
}
