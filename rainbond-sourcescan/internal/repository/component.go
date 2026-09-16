package repository

import (
	"gorm.io/gorm"
	"rainbond-sourcescan/internal/model"
)

type ComponentRepository interface {
	Create(component *model.Component) error
	FindByID(id uint) (*model.Component, error)
	FindByComponentID(componentID string) (*model.Component, error)
	Update(component *model.Component) error
	Delete(id uint) error
	DeleteByComponentID(componentID string) error
}

type componentRepository struct {
	db *gorm.DB
}

func NewComponentRepository(db *gorm.DB) ComponentRepository {
	return &componentRepository{db: db}
}

func (r *componentRepository) Create(component *model.Component) error {
	return r.db.Create(component).Error
}

func (r *componentRepository) FindByID(id uint) (*model.Component, error) {
	var component model.Component
	err := r.db.First(&component, id).Error
	if err != nil {
		return nil, err
	}
	return &component, nil
}

func (r *componentRepository) FindByComponentID(componentID string) (*model.Component, error) {
	var component model.Component
	err := r.db.Where("component_id = ?", componentID).First(&component).Error
	if err != nil {
		return nil, err
	}
	return &component, nil
}

func (r *componentRepository) Update(component *model.Component) error {
	return r.db.Save(component).Error
}

func (r *componentRepository) Delete(id uint) error {
	return r.db.Delete(&model.Component{}, id).Error
}

func (r *componentRepository) DeleteByComponentID(componentID string) error {
	return r.db.Where("component_id = ?", componentID).Delete(&model.Component{}).Error
}
