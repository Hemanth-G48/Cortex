from app.models.user import User
from app.models.course import Course, CourseGapAnalysis, CourseSyncLog
from app.models.grade import Grade, CourseWeight
from app.models.assignment import Assignment, Exam
from app.models.note import Note, Goal
from app.models.writer_draft import WriterDraft
from app.models.writer_edit_proposal import WriterEditProposal
from app.models.writer_draft_revision import WriterDraftRevision
from app.models.task import Task, Reminder, Schedule
from app.models.habit import Habit, HabitLog
from app.models.pomodoro import PomodoroSession
from app.models.fitness import (
    Workout,
    FitnessGoal,
    Exercise,
    MuscleGroup,
    WorkoutSplit,
    Expense,
    PersonalRecord,
    DietPlan,
)
from app.models.journal import JournalEntry
from app.models.quest import Quest, QuestTask
from app.models.project import Project, ProjectTask
from app.models.life_area import LifeArea
from app.models.character import Character
from app.models.reward import Reward
from app.models.mission import Mission, MissionTask
from app.models.schedule_event import ScheduleEvent
from app.models.daily_log import DailyLog
# NOTE: the legacy `events` table model (app/models/event.py) is retired
# in code — events live in the calendar store. The physical table stays
# in student_os.db until the owner runs the migration with --retire.
from app.models.flashcard import FlashcardDeck, Flashcard
from app.models.study_plan import StudyPlan
from app.models.google_oauth import GoogleToken
from app.models.mood_log import MoodLog
from app.models.sleep_log import SleepLog
from app.models.institution import Institution
from app.models.curriculum_course import CurriculumCourse
from app.models.curriculum_subject import CurriculumSubject
from app.models.curriculum_unit import CurriculumUnit
from app.models.material import Material
from app.models.summary import Summary
from app.models.quiz import Quiz
from app.models.quiz_attempt import QuizAttempt
from app.models.book import Book
from app.models.book_gap import BookGapAnalysis, BookGapItem, BookGapTopic, BookConceptState
from app.models.braindump import BrainDump
from app.models.daily_schedule_item import DailyScheduleItem
from app.models.day_review import DayReview
from app.models.notification import Notification
from app.models.kb import (
    KbChunk,
    KbCitation,
    KbConcept,
    KbDocument,
    KbDocumentTag,
    KbEdge,
    KbEmbedding,
    KbEmbeddingSpace,
    KbEvalRun,
    KbFlashcardCandidate,
    KbGenerationLog,
    KbJob,
    KbQualitySuggestion,
    KbQuizLink,
    KbSearchEvent,
    KbSource,
    KbSummary,
    KbTag,
    KbVersion,
    Roadmap,
    SubjectProfile,
    Topic,
    TopicDependency,
    RevisionSchedule,
    LearningEvent,
    MasteryOverride,
    TopicConceptLink,
    ReviewStrategyBinding,
    Lab,
    Attendance,
    MicroSession,
    TutorSession,
    TutorMessage,
    PracticeQuestion,
    PracticeInteraction,
    PracticeReviewState,
    PracticeReviewEvent,
    QuestionImportBatch,
    MockTest,
    MockTestAttempt,
    InterviewSession,
    AdaptiveState,
    MistakeAnalysis,
    CaptureXpGrant,
    UserSkill,
    UserPreference,
    UserMemory,
    GoalGapAnalysis,
    GapAnalysisHistory,
    MissingNoteSuggestion,
    OutdatedNote,
    CategorizeSuggestion,
    AiInsight,
    AgentRun,
    EpisodicMemory,
    Reflection,
    AiLog,
    PromptVersion,
    ContextOverride,
    LearningDependency,
    LearningPath,
    LearningPathResource,
    LearningPlan,
    LearningResource,
    LearningTask,
    PortswiggerSession,
    KbFolder,
    FolderGapAnalysis,
)

__all__ = [
    "Assignment",
    "Character",
    "Course",
    "CourseGapAnalysis",
    "CourseSyncLog",
    "CourseWeight",
    "Grade",
    "DailyLog",
    "Exam",
    "FitnessGoal",
    "Flashcard",
    "FlashcardDeck",
    "GoogleToken",
    "Exercise",
    "MuscleGroup",
    "WorkoutSplit",
    "Expense",
    "PersonalRecord",
    "DietPlan",
    "Goal",
    "Habit",
    "HabitLog",
    "JournalEntry",
    "LifeArea",
    "Mission",
    "MissionTask",
    "MoodLog",
    "Note",
    "WriterDraft",
    "WriterEditProposal",
    "WriterDraftRevision",
    "Reward",
    "PomodoroSession",
    "Project",
    "ProjectTask",
    "Quest",
    "QuestTask",
    "Reminder",
    "Schedule",
    "SleepLog",
    "StudyPlan",
    "ScheduleEvent",
    "Task",
    "User",
    "Workout",
    "Institution",
    "CurriculumCourse",
    "CurriculumSubject",
    "CurriculumUnit",
    "Material",
    "Summary",
    "Quiz",
    "QuizAttempt",
    "Book",
    "BrainDump",
    "DailyScheduleItem",
    "DayReview",
    "Notification",
    "KbChunk",
    "KbCitation",
    "KbConcept",
    "KbDocument",
    "KbDocumentTag",
    "KbEdge",
    "KbEmbedding",
    "KbEmbeddingSpace",
    "KbEvalRun",
    "KbFlashcardCandidate",
    "KbGenerationLog",
    "KbJob",
    "KbQualitySuggestion",
    "KbQuizLink",
    "KbSearchEvent",
    "KbSource",
    "KbSummary",
    "KbTag",
    "KbVersion",
    "AiInsight",
    "Roadmap",
    "SubjectProfile",
    "Topic",
    "TopicDependency",
    "RevisionSchedule",
    "LearningEvent",
    "MasteryOverride",
    "TopicConceptLink",
    "ReviewStrategyBinding",
    "Lab",
    "Attendance",
    "MicroSession",
    "TutorSession",
    "TutorMessage",
    "PracticeQuestion",
    "PracticeInteraction",
    "PracticeReviewState",
    "PracticeReviewEvent",
    "QuestionImportBatch",
    "MockTest",
    "MockTestAttempt",
    "InterviewSession",
    "AdaptiveState",
    "MistakeAnalysis",
    "CaptureXpGrant",
    "UserSkill",
    "UserPreference",
    "UserMemory",
    "GoalGapAnalysis",
    "GapAnalysisHistory",
    "MissingNoteSuggestion",
    "OutdatedNote",
    "CategorizeSuggestion",
    "AgentRun",
    "EpisodicMemory",
    "Reflection",
    "AiLog",
    "PromptVersion",
    "ContextOverride",
    "BookGapAnalysis",
    "BookGapItem",
    "BookGapTopic",
    "BookConceptState",
    "KbFolder",
    "FolderGapAnalysis",
]
