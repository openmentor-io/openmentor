/**
 * Barrel export for all types
 */

// Mentor domain types
export type {
  CalendarType,
  ExperienceLevel,
  Price,
  MentorTag,
  Tag,
  MentorBase,
  MentorProfileStatus,
  MentorPhotoStyle,
  MentorWithSecureFields,
  MentorListItem,
  MentorCardItem,
  MentorCatalogItem,
} from './mentor'
export { hasMentorSecureFields } from './mentor'

// API types
export type {
  GetAllMentorsParams,
  GetOneMentorParams,
  ContactMentorRequest,
  ContactMentorResponse,
  ScheduleMigrationRequest,
  ScheduleMigrationResponse,
  ConfirmMentorEmailRequest,
  ConfirmMentorEmailResponse,
  SaveProfileRequest,
  SaveProfileResponse,
  UploadProfilePictureRequest,
  UploadProfilePictureResponse,
  UpdateProfileStatusRequest,
  UpdateProfileStatusResponse,
  ProfilePictureData,
  RegisterMentorRequest,
  RegisterMentorResponse,
  UsernameAvailabilityResult,
  UsernameStatusResponse,
  ChangeUsernameResponse,
  ApiHandler,
  ApiErrorResponse,
  GoApiInternalRequest,
  GoApiRequestOptions,
} from './api'
export { HttpError } from './api'

// Filter types
export type {
  FiltersConfig,
  FilterCategory,
  FilterState,
  BooleanFilterState,
  AppliedFilters,
  UseMentorsReturn,
} from './filters'

// Component prop types
export type {
  ChildrenProps,
  ClassNameProps,
  SectionProps,
  SectionTitleProps,
  MentorsListProps,
  MentorsFiltersProps,
  MentorsSearchProps,
  ImageUploadData,
  ProfileFormData,
  ImageUploadStatus,
  ProfileFormProps,
  ContactMentorFormProps,
  ContactFormData,
  FilterGroupDropdownProps,
  NotificationProps,
  MetaHeaderProps,
  WysiwygEditor,
  WysiwygProps,
  KoalendarProps,
  CalendlabWidgetProps,
  HtmlContentProps,
  NavHeaderProps,
} from './components'

// Config types
export type { SEOConfig, DonateItem, LoggerConfig, HttpConfig, ConstantsConfig } from './config'

// Mentor requests types (admin)
export type {
  RequestStatus,
  DeclineReasonValue,
  MentorClientRequest,
  DeclineRequestPayload,
  UpdateStatusPayload,
  RequestsListResponse,
  MentorSession,
  RequestLoginPayload,
  VerifyLoginPayload,
  AuthResponse,
  SortOrder,
} from './mentor-requests'
export {
  ALL_REQUEST_STATUSES,
  ACTIVE_STATUSES,
  PAST_STATUSES,
  STATUS_TRANSITIONS,
  STATUS_LABELS,
  STATUS_COLORS,
  DECLINE_REASONS,
} from './mentor-requests'

// Mentee dashboard types (D95)
export type {
  MenteeSession,
  MenteeRequestGroup,
  MenteeRequestMentor,
  MenteeReview,
  MenteeRequest,
  MenteeRequestsResponse,
  MenteeSubmitReviewPayload,
} from './mentee'

// Admin moderation types
export type {
  ModeratorRole,
  MentorModerationFilter,
  MentorModerationStatus,
  AdminSession,
  AdminMentorListItem,
  AdminMentorDetails,
  AdminMentorsListResponse,
  AdminMentorResponse,
  AdminMentorProfileUpdateRequest,
  AdminStatusUpdateRequest,
  AdminRequestStatusUpdateRequest,
  AdminRequestStatusFilter,
  AdminRequestMentor,
  AdminClientRequest,
  AdminRequestsPage,
  AdminRequestListQuery,
} from './admin-moderation'

// Draft-workflow types (mentor submit-for-review + admin return)
export type { SubmitProfileResponse, AdminMentorReturnRequest } from './api'

// Profile deletion (D70)
export type {
  DeleteProfileRequest,
  DeleteProfileResponse,
  AdminMentorDeleteRequest,
} from './api'
