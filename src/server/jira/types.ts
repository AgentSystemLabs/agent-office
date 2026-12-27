export interface JiraConfig {
  boardUrl: string;
  email?: string;
  apiToken?: string;
  jql?: string;
  name?: string;
  [key: string]: unknown;
}
