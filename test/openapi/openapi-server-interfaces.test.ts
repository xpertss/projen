import {
  JavaMavenProject,
  JavaSpringBootProject,
  OpenApiContractProject,
  OpenApiServerInterfaces,
  OpenApiServerInterfacesOptions,
} from '../../src';
import { synthSnapshot } from '../util';

const SERVER = { name: 'obeya-server', groupId: 'org.xpertss.obeya', artifactId: 'obeya-server' };
const OPTIONS: OpenApiServerInterfacesOptions = {
  specsArtifact: 'org.xpertss.obeya/obeya-api-specs@1.4.0',
  specs: ['public', 'runner'],
  packages: { public: 'org.xpertss.obeya.api.publicapi' },
};

function bootPom(options: OpenApiServerInterfacesOptions = OPTIONS): string {
  const project = new JavaSpringBootProject(SERVER);
  new OpenApiServerInterfaces(project, options);
  return synthSnapshot(project)['pom.xml'];
}

test('unpacks the specs jar at initialize; its version is managed like any dependency', () => {
  const pom = bootPom();
  expect(pom).toMatch(/<id>unpack-openapi-specs<\/id>\s*<phase>initialize<\/phase>\s*<goals>\s*<goal>unpack<\/goal>/);
  expect(pom).toMatch(/<artifactItem>\s*<groupId>org\.xpertss\.obeya<\/groupId>\s*<artifactId>obeya-api-specs<\/artifactId>\s*<type>jar<\/type>\s*<outputDirectory>\$\{project\.build\.directory\}\/openapi-specs<\/outputDirectory>/);
  expect(pom).toMatch(/<dependencyManagement>[\s\S]*<artifactId>obeya-api-specs<\/artifactId>\s*<version>1\.4\.0<\/version>[\s\S]*<\/dependencyManagement>/);
});

test('one spring execution per selected spec, interfaces in <root>.server, nothing under src/', () => {
  const pom = bootPom();
  expect([...pom.matchAll(/<id>(server-[a-z]+)<\/id>/g)].map((m) => m[1])).toEqual(['server-public', 'server-runner']);
  expect(pom).toContain('<inputSpec>${project.build.directory}/openapi-specs/specs/runner/openapi.yaml</inputSpec>');
  expect(pom).toContain('<apiPackage>org.xpertss.obeya.api.publicapi.server</apiPackage>');
  expect(pom).toContain('<modelPackage>org.xpertss.obeya.api.runner.server.model</modelPackage>');
  expect(pom).toContain('<interfaceOnly>true</interfaceOnly>');
  expect(pom).toContain('<useSpringBoot4>true</useSpringBoot4>');
  expect(pom).toContain('<useJackson3>true</useJackson3>');
  for (const output of pom.matchAll(/<output>([^<]*)<\/output>/g)) {
    expect(output[1]).toMatch(/^\$\{project\.build\.directory\}\//);
  }
});

test('the generator version is the one the contract repo client uses', () => {
  const contract = new OpenApiContractProject({
    name: 'obeya-api',
    groupId: 'org.xpertss.obeya',
    artifactId: 'obeya-api',
    description: 'd',
    url: 'https://github.com/xpertss/obeya-api',
    developers: [{ name: 'Dev' }],
    specs: [{ name: 'job' }],
  });
  const generator = (pom: string) => /<artifactId>openapi-generator-maven-plugin<\/artifactId>\s*<version>([^<]+)<\/version>/.exec(pom)?.[1];
  const contractVersion = generator(synthSnapshot(contract)['pom.xml']);
  expect(contractVersion).toMatch(/^\d+\.\d+\.\d+$/);
  expect(generator(bootPom())).toBe(contractVersion);
});

test('D2: a keyword spec without a package fails; packages must name selected specs', () => {
  expect(() => bootPom({ ...OPTIONS, packages: undefined })).toThrow(/spec "public" cannot be a Java package segment/);
  expect(() => bootPom({ ...OPTIONS, packages: { job: 'org.x.job' } })).toThrow(/packages names spec "job"/);
  expect(() => bootPom({ ...OPTIONS, specsArtifact: 'org.xpertss.obeya/obeya-api-specs' })).toThrow(/needs a version/);
});

test('extra dependencies: versionless under the Spring Boot BOM, pinned elsewhere', () => {
  expect(bootPom()).toMatch(/<artifactId>jakarta\.validation-api<\/artifactId>\s*<\/dependency>/);

  const plain = new JavaMavenProject(SERVER);
  new OpenApiServerInterfaces(plain, { ...OPTIONS, specs: ['runner'], packages: undefined });
  expect(synthSnapshot(plain)['pom.xml']).toMatch(/<artifactId>jakarta\.validation-api<\/artifactId>\s*<version>\d+\.\d+\.\d+<\/version>/);
});
