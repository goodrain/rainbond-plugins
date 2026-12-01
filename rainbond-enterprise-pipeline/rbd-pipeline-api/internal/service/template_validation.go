package service

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"github.com/robfig/cron/v3"
	"gopkg.in/yaml.v3"
)

// ErrInvalidTemplate distinguishes user input failures from storage/Kubernetes errors.
var ErrInvalidTemplate = errors.New("invalid workflow template")

var workflowCronParser = cron.NewParser(cron.SecondOptional | cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow | cron.Descriptor)

func templateInputError(format string, args ...interface{}) error {
	return fmt.Errorf("%w: %s", ErrInvalidTemplate, fmt.Sprintf(format, args...))
}

func normalizeAndValidateTemplate(template *model.WorkflowTemplate) error {
	template.Name = strings.TrimSpace(template.Name)
	if template.Name == "" || utf8.RuneCountInString(template.Name) > 255 {
		return templateInputError("name must contain 1 to 255 characters")
	}
	// Normalize copied slices, retaining every executor-specific configuration field.
	if template.Stages != nil {
		stages := make(model.StagesJSON, len(template.Stages))
		copy(stages, template.Stages)
		for i := range stages {
			stage := &stages[i]
			if stage.TaskLayout != "serial" && stage.TaskLayout != "parallel" {
				return templateInputError("stages[%d].taskLayout must be serial or parallel", i)
			}
			if stage.Tasks != nil {
				stage.Tasks = append([]model.Task{}, stage.Tasks...)
			}
			names := map[string]struct{}{}
			for j := range stage.Tasks {
				task := &stage.Tasks[j]
				task.Name = strings.TrimSpace(task.Name)
				if task.Name == "" {
					return templateInputError("stages[%d].tasks[%d].name is required", i, j)
				}
				if _, exists := names[task.Name]; exists {
					return templateInputError("stages[%d] task names must be unique", i)
				}
				names[task.Name] = struct{}{}
				switch task.Type {
				case "deploy", "notification", "approval", "grayscale", "rollback":
				default:
					return templateInputError("stages[%d].tasks[%d].type is unsupported", i, j)
				}
				if _, err := json.Marshal(task.Config); err != nil {
					return templateInputError("stages[%d].tasks[%d].config must contain JSON-compatible values", i, j)
				}
			}
		}
		template.Stages = stages
	}
	for i, trigger := range template.Triggers {
		if trigger.Type != "schedule" && trigger.Type != "template_version" {
			return templateInputError("triggers[%d].type is unsupported", i)
		}
		if _, err := json.Marshal(trigger.Config); err != nil {
			return templateInputError("triggers[%d].config must contain JSON-compatible values", i)
		}
		if !trigger.Enabled {
			continue
		}
		if trigger.Type == "schedule" {
			expression, ok := trigger.Config["cron"].(string)
			if !ok || strings.TrimSpace(expression) == "" {
				return templateInputError("triggers[%d].config.cron is required", i)
			}
			if _, err := workflowCronParser.Parse(expression); err != nil {
				return templateInputError("triggers[%d].config.cron is invalid", i)
			}
		} else {
			id, ok := trigger.Config["templateId"].(string)
			if !ok || strings.TrimSpace(id) == "" {
				return templateInputError("triggers[%d].config.templateId is required", i)
			}
		}
	}
	return nil
}

func validateExecutableTemplate(template *model.WorkflowTemplate) error {
	if err := normalizeAndValidateTemplate(template); err != nil {
		return err
	}
	if len(template.Stages) == 0 {
		return templateInputError("execution requires at least one stage")
	}
	for i, stage := range template.Stages {
		if strings.TrimSpace(stage.Name) == "" {
			return templateInputError("stages[%d].name is required before execution", i)
		}
		if len(stage.Tasks) == 0 {
			return templateInputError("stages[%d] requires at least one task before execution", i)
		}
	}
	return nil
}

func decodeTemplateYAML(data []byte) (*CreateTemplateRequest, error) {
	decoder := yaml.NewDecoder(bytes.NewReader(data))
	var document yaml.Node
	if err := decoder.Decode(&document); err != nil {
		return nil, templateInputError("failed to parse YAML")
	}
	var extra yaml.Node
	if err := decoder.Decode(&extra); err != io.EOF {
		return nil, templateInputError("exactly one YAML document is required")
	}
	if len(document.Content) != 1 {
		return nil, templateInputError("YAML document is empty")
	}
	root := document.Content[0]
	if root.Kind == yaml.MappingNode {
		for i := 0; i < len(root.Content); i += 2 {
			if root.Content[i].Value != "stages" {
				continue
			}
			sequence := root.Content[i+1]
			if sequence.Kind != yaml.SequenceNode {
				continue
			}
			for _, stage := range sequence.Content {
				if stage.Kind == yaml.AliasNode {
					stage = stage.Alias
				}
				if stage == nil || stage.Kind != yaml.MappingNode {
					continue
				}
				modern, legacy := -1, -1
				for j := 0; j < len(stage.Content); j += 2 {
					if stage.Content[j].Value == "taskLayout" {
						modern = j
					}
					if stage.Content[j].Value == "tasklayout" {
						legacy = j
					}
				}
				if modern >= 0 && legacy >= 0 {
					if stage.Content[modern+1].Value != stage.Content[legacy+1].Value {
						return nil, templateInputError("taskLayout and legacy tasklayout conflict")
					}
					stage.Content = append(stage.Content[:legacy], stage.Content[legacy+2:]...)
				} else if legacy >= 0 {
					stage.Content[legacy].Value = "taskLayout"
				}
			}
		}
	}
	// Decode the entire normalized document with KnownFields so unknown task,
	// trigger or top-level attributes cannot disappear during a successful import.
	canonical, err := yaml.Marshal(&document)
	if err != nil {
		return nil, templateInputError("failed to read YAML document")
	}
	strict := yaml.NewDecoder(bytes.NewReader(canonical))
	strict.KnownFields(true)
	var request CreateTemplateRequest
	if err := strict.Decode(&request); err != nil {
		return nil, templateInputError("YAML fields or values are invalid")
	}
	return &request, nil
}
