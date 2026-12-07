package cleanup

// checkpoint preserves the original deletion receipt before reclamation starts.
func (q *Queue) checkpoint(job Job) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	next := q.state.copyIndex()
	next.Jobs[job.ID] = job
	if err := q.persist(next); err != nil {
		q.failed = true
		return err
	}
	return nil
}

// TaskResult projects overall progress without rewriting immutable deletion evidence.
func (q *Queue) TaskResult(task *Task) *Task {
	if task == nil {
		return nil
	}
	result := clone(*task)
	q.mu.Lock()
	defer q.mu.Unlock()
	for _, job := range q.state.Jobs {
		if job.Kind != "execute" || job.Cluster != task.Cluster || job.TaskID != task.ID || job.GCTarget == nil {
			continue
		}
		result.CleanupState, result.CleanupError = job.State, job.ErrorCode
		result.GC = clone(job.GC)
		pending := false
		for _, item := range task.Items {
			pending = pending || item.State == "pending_gc"
		}
		result.CanResume = pending && job.State == "failed" && (job.GC == nil || job.GC.State != "finished")
		break
	}
	return &result
}
