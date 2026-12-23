import { Component, javascript } from 'projen';
import { StarterFile } from '../common/starter-file';

/**
 * Full TypeScript application source structure (handlers/business logic),
 * layered on top of `CdkTypescriptProject`'s pure-infra scaffold. Written once.
 */
export class AppRuntimeScaffold extends Component {
  constructor(project: javascript.NodeProject, appEntryPoint = 'src/app.ts') {
    super(project, 'AppRuntimeScaffold');

    new StarterFile(project, appEntryPoint, [
      'export function handler() {',
      '  // TODO: implement application entrypoint',
      '}',
    ]);
    new StarterFile(project, 'src/handlers/example.ts', [
      'import type { APIGatewayProxyHandler } from "aws-lambda";',
      '',
      'export const exampleHandler: APIGatewayProxyHandler = async (event) => {',
      '  return {',
      '    statusCode: 200,',
      '    body: JSON.stringify({ message: "ok" }),',
      '  };',
      '};',
    ]);

    project.addDevDeps('@types/aws-lambda');
  }
}
