'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  ChevronLeft,
  ChevronRight,
  Save,
  FileDown,
  FileText,
  Check,
  AlertCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Card, CardContent } from '@/components/ui/card';
import { useAssessment } from '@/hooks/useAssessment';
import { cn } from '@/lib/utils';
import { downloadFilledPDF, downloadReportPDF } from '@/lib/pdfGenerator';
import { TraqTemplateMissingError } from '@/lib/2026-12-28_traq-form-template';
import { FieldToolbox } from './2026-10-27_field-toolbox';

// Form sections
import { HeaderSection } from './sections/HeaderSection';
import { TargetSection } from './sections/TargetSection';
import { SiteFactorsSection } from './sections/SiteFactorsSection';
import { TreeHealthSection } from './sections/TreeHealthSection';
import { LoadFactorsSection } from './sections/LoadFactorsSection';
import { CrownBranchesSection } from './sections/CrownBranchesSection';
import { TrunkSection } from './sections/TrunkSection';
import { RootsSection } from './sections/RootsSection';
import { RiskCategorizationSection } from './sections/RiskCategorizationSection';
import { MitigationSection } from './sections/MitigationSection';

const SECTIONS = [
  { id: 'header', title: 'Header & Tree Info', component: HeaderSection },
  { id: 'targets', title: 'Target Assessment', component: TargetSection },
  { id: 'site', title: 'Site Factors', component: SiteFactorsSection },
  { id: 'health', title: 'Tree Health', component: TreeHealthSection },
  { id: 'load', title: 'Load Factors', component: LoadFactorsSection },
  { id: 'crown', title: 'Crown & Branches', component: CrownBranchesSection },
  { id: 'trunk', title: 'Trunk', component: TrunkSection },
  { id: 'roots', title: 'Roots & Root Collar', component: RootsSection },
  { id: 'risk', title: 'Risk Categorization', component: RiskCategorizationSection },
  { id: 'mitigation', title: 'Mitigation & Summary', component: MitigationSection },
];

interface AssessmentFormProps {
  assessmentId?: string;
}

export function AssessmentForm({ assessmentId }: AssessmentFormProps) {
  const router = useRouter();
  const [currentSection, setCurrentSection] = useState(0);
  const autoSaveTimerRef = useRef<NodeJS.Timeout | null>(null);
  const completedRef = useRef(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isToolRunning, setIsToolRunning] = useState(false);

  const {
    assessment,
    isLoading,
    isSaving,
    error,
    updateField,
    save,
    complete,
    addFieldReading,
    useDbhReading,
    addTarget,
    removeTarget,
    addRiskRow,
    removeRiskRow,
    addMitigationOption,
    removeMitigationOption,
    addBranchFailureAssessment,
  } = useAssessment(assessmentId);

  // Save shortly after edits; also save when the tab is hidden or the form unmounts.
  const latestSaveRef = useRef(save);
  useEffect(() => {
    latestSaveRef.current = save;
  }, [save]);

  useEffect(() => {
    const flush = () => {
      if (!completedRef.current) void latestSaveRef.current();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  useEffect(() => {
    if (!assessment) return;

    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
    }

    autoSaveTimerRef.current = setTimeout(() => {
      void latestSaveRef.current();
    }, 1000);

    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, [assessment]);

  const handleSave = useCallback(async () => {
    await save();
  }, [save]);

  const handleComplete = useCallback(async () => {
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    if (await complete()) {
      completedRef.current = true;
      router.push('/');
    }
  }, [complete, router]);

  const goToSection = useCallback((index: number) => {
    setCurrentSection(index);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const nextSection = useCallback(() => {
    if (currentSection < SECTIONS.length - 1) {
      goToSection(currentSection + 1);
    }
  }, [currentSection, goToSection]);

  const prevSection = useCallback(() => {
    if (currentSection > 0) {
      goToSection(currentSection - 1);
    }
  }, [currentSection, goToSection]);

  const handleExportPDF = useCallback(async () => {
    if (!assessment) return;
    setIsExporting(true);
    try {
      if (!await save()) return;
      await downloadFilledPDF(assessment);
    } catch (error) {
      if (error instanceof TraqTemplateMissingError) {
        if (confirm(
          'The official ISA TRAQ form is not included with this app. Download it from ISA and import it in Settings to fill it. Generate Report works without it.\n\nOpen Settings now?'
        )) {
          router.push('/settings#traq-form');
        }
        return;
      }
      console.error('Failed to export PDF:', error);
      alert('Failed to export PDF. Please try again.');
    } finally {
      setIsExporting(false);
    }
  }, [assessment, save, router]);

  const handleExportReport = useCallback(async () => {
    if (!assessment) return;
    setIsExporting(true);
    try {
      if (!await save()) return;
      await downloadReportPDF(assessment);
    } catch (error) {
      console.error('Failed to export report:', error);
      alert('Failed to export report. Please try again.');
    } finally {
      setIsExporting(false);
    }
  }, [assessment, save]);

  if (isLoading) {
    return (
      <div className="container py-8">
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-accent" />
        </div>
      </div>
    );
  }

  if (error && !assessment) {
    return (
      <div className="container py-8">
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <AlertCircle className="h-12 w-12 text-red-500 mb-4" />
            <h3 className="text-lg font-medium text-foreground mb-1">Error</h3>
            <p className="text-sm text-muted-foreground">{error}</p>
            <Button
              className="mt-4"
              variant="outline"
              onClick={() => router.push('/')}
            >
              Go Back
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!assessment) return null;

  const CurrentSectionComponent = SECTIONS[currentSection].component;

  return (
    <div className="container py-4 pb-24">
      {error && (
        <div role="alert" className="mb-4 rounded-md border border-red-400 bg-red-50 p-4 text-red-900">
          <p>{error}</p>
          <Button variant="outline" className="mt-2" onClick={handleSave} disabled={isSaving}>
            Retry Save
          </Button>
        </div>
      )}
      {/* Section Navigation (Stepper) */}
      <FieldToolbox assessment={assessment} onReading={addFieldReading} onUseDbh={useDbhReading} onBusyChange={setIsToolRunning} />
      <div className="mb-6 overflow-x-auto pb-2">
        <div className="flex gap-1 min-w-max">
          {SECTIONS.map((section, index) => (
            <button
              key={section.id}
              onClick={() => goToSection(index)}
              className={cn(
                'px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap',
                index === currentSection
                  ? 'bg-primary text-primary-foreground'
                  : index < currentSection
                  ? 'bg-accent/20 text-accent-foreground hover:bg-accent/30'
                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
              )}
            >
              <span className="mr-1">{index + 1}.</span>
              {section.title}
            </button>
          ))}
        </div>
      </div>

      {/* Progress Bar */}
      <div className="mb-6">
        <div className="flex items-center justify-between text-sm text-muted-foreground mb-1">
          <span>
            Section {currentSection + 1} of {SECTIONS.length}
          </span>
          <span>Form navigation</span>
        </div>
        <div className="h-2 bg-muted rounded-full overflow-hidden">
          <div
            className="h-full bg-accent transition-all duration-300"
            style={{ width: `${((currentSection + 1) / SECTIONS.length) * 100}%` }}
          />
        </div>
      </div>

      {/* Section Title */}
      <div className="mb-4">
        <h2 className="text-xl font-bold text-foreground">{SECTIONS[currentSection].title}</h2>
        {currentSection < 8 && (
          <p className="text-sm text-muted-foreground">Page 1 - Field Assessment</p>
        )}
        {currentSection >= 8 && (
          <p className="text-sm text-muted-foreground">Page 2 - Risk Analysis & Mitigation</p>
        )}
      </div>

      {/* Current Section */}
      <Card>
        <CardContent className="pt-6">
          <CurrentSectionComponent
            assessment={assessment}
            updateField={updateField}
            addTarget={addTarget}
            removeTarget={removeTarget}
            addRiskRow={addRiskRow}
            removeRiskRow={removeRiskRow}
            addMitigationOption={addMitigationOption}
            removeMitigationOption={removeMitigationOption}
            addBranchFailureAssessment={addBranchFailureAssessment}
          />
        </CardContent>
      </Card>

      {/* Navigation Buttons - Fixed at bottom */}
      <div className="fixed bottom-0 left-0 right-0 bg-background border-t shadow-lg z-40">
        <div className="container py-3 flex items-center justify-between gap-2">
          <Button
            variant="outline"
            onClick={prevSection}
            disabled={currentSection === 0}
          >
            <ChevronLeft className="h-4 w-4 mr-1" />
            Previous
          </Button>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={handleSave}
              disabled={isSaving}
              className="text-accent border-accent hover:bg-accent/10"
            >
              <Save className="h-4 w-4 mr-1" />
              {isSaving ? 'Saving...' : 'Save'}
            </Button>

            {/* Export Dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                disabled={isExporting}
                className="text-blue-600 border-blue-600 hover:bg-blue-50"
                aria-label="Export assessment options"
              >
                <FileDown className="h-4 w-4 mr-1" />
                {isExporting ? 'Exporting...' : 'Export'}
              </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="end">
                <DropdownMenuItem
                  onSelect={() => void handleExportPDF()}
                  disabled={isExporting}
                >
                  <FileDown className="h-4 w-4" />
                  Fill TRAQ Form
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => void handleExportReport()}
                  disabled={isExporting}
                >
                  <FileText className="h-4 w-4" />
                  Generate Report
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {currentSection === SECTIONS.length - 1 && (
              <Button
                onClick={handleComplete}
                disabled={isSaving || isToolRunning}
                className="bg-primary hover:bg-primary/90"
              >
                <Check className="h-4 w-4 mr-1" />
                Complete
              </Button>
            )}
          </div>

          <Button
            onClick={nextSection}
            disabled={currentSection === SECTIONS.length - 1}
            className="bg-primary hover:bg-primary/90"
          >
            Next
            <ChevronRight className="h-4 w-4 ml-1" />
          </Button>
        </div>
      </div>
    </div>
  );
}
