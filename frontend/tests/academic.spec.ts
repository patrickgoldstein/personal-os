import { ensureLearningFixture } from './learningFixture';
import { expect,test,type APIRequestContext } from '@playwright/test';
import { openStudioView } from './navHelper';
async function seed(request:APIRequestContext,name:string){
 const course=(await (await request.post('/api/courses',{data:{name}})).json()).id;
 const module=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 12'}})).json()).id;
 const section=(await (await request.post('/api/modules/'+module+'/sections',{data:{name:'Residues'}})).json()).id;
 await request.put('/api/sections/'+section,{data:{guide:'# First concept\n\nOriginal guide.\n\n# Second concept\n\nAnother concept.'}});
 for(let i=1;i<=5;i++)await request.post('/api/modules/'+module+'/questions',{data:{source:'Homework',label:'Question '+i,group_name:'Residues',statement:'Synthetic practice '+i,solution:'Answer '+i}});
 return {course,module,section};
}
test('focused reading and unpublished draft survive navigation and reload',async({page,request})=>{
 const {course}=await seed(request,'Reading demo');
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();
 const reader=page.getByLabel('Reading content');
 await expect(reader.getByText('Original guide.',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Next concept'}).click();
 await expect(reader.getByText('Another concept.',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Manage content',exact:true}).click();
 await page.getByRole('button',{name:'Edit guide',exact:true}).click();
 await page.locator('.guide-editor textarea').fill('# Draft\n\nUnpublished text');
 await expect(page.getByText('Local draft · not published')).toBeVisible();
 await expect(reader.getByText('Another concept.',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Course home',exact:true}).click();
 await page.reload();
 await page.getByRole('button',{name:'Resume learning'}).click();
 await expect(reader.getByText('Another concept.',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Manage content',exact:true}).click();
 await page.getByRole('button',{name:'Edit guide',exact:true}).click();
 await expect(page.locator('.guide-editor textarea')).toHaveValue('# Draft\n\nUnpublished text');
});
test('two-question review resumes, suggests assessment, and finishes',async({page,request})=>{
 const {course}=await seed(request,'Dojo demo');
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();
 await page.getByRole('tab',{name:/By Module/}).click();
 await page.getByRole('button',{name:'Practice →',exact:true}).click();
 await page.getByRole('button',{name:'Start 2-question review'}).click();
 await expect(page.locator('.dojo-player .question-card')).toHaveCount(1);
 await expect(page.getByText('Question 1 of 2',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Incorrect',exact:true}).click();
 await page.getByRole('button',{name:'Save & exit',exact:true}).click();
 await page.getByRole('tab',{name:'Today',exact:true}).click();
 await page.getByRole('button',{name:'Resume Active Session →'}).click();
 await expect(page.getByText('Question 2 of 2',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Incorrect',exact:true}).click();
 await expect(page.getByText('Suggested assessment:',{exact:false})).toBeVisible();
 await expect(page.getByRole('button',{name:'Needs relearning',exact:false})).toHaveAttribute('aria-pressed','true');
 await page.getByRole('button',{name:'Save assessment & finish'}).click();
 await expect(page.getByText('Review complete!',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Exit to Dojo overview'}).click();
 await page.getByRole('tab',{name:/By Module/}).click();
 await expect(page.getByText('Needs relearning',{exact:true})).toBeVisible();
});
test('exam mode hides help and saved solution until completed',async({page,request})=>{
 const {course}=await seed(request,'Exam demo');
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();
 await page.getByRole('tab',{name:/By Module/}).click();
 await page.getByRole('button',{name:'Practice →',exact:true}).click();
 await page.getByRole('button',{name:/Original HW\/Quiz Bank/}).click();
 await page.getByLabel('Practice strategy').selectOption('Exam');
 await page.getByRole('button',{name:'Start 2-question review'}).click();
 await expect(page.getByText('Exam mode: tutor and solutions are hidden until you finish.')).toBeVisible();
 await expect(page.getByRole('button',{name:'Get a hint'})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Check solution'})).toHaveCount(0);
 await page.getByRole('button',{name:'Independent',exact:true}).click();
 await page.getByRole('button',{name:'Independent',exact:true}).click();
 await page.getByRole('button',{name:'Save assessment & finish'}).click();
 await page.getByRole('button',{name:'Revisit this session'}).click();
 await page.getByRole('button',{name:'Check solution'}).click();
 await expect(page.locator('.dojo-player .solution-panel')).toBeVisible();
});

test('focused reading follows concept context without redundant tutor buttons',async({page,request})=>{
 const {course}=await seed(request,'Focused tutor demo');
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();
 await expect(page.locator('.tutor-context strong')).toHaveText('First concept');
 await expect(page.getByRole('button',{name:'Ask tutor about this concept'})).toHaveCount(0);
 await page.getByRole('button',{name:'Next concept'}).click();
 await expect(page.locator('.tutor-context strong')).toHaveText('Second concept');
 await page.locator('.reader-contents summary').click();
 await page.getByRole('button',{name:'1. First concept',exact:true}).click();
 await expect(page.locator('.tutor-context strong')).toHaveText('First concept');
 await expect(page.getByRole('button',{name:'Send ↑'})).toBeDisabled();
});

test('reader sends the currently visible concept on Send without a cloud-consent checkbox',async({page,request})=>{
 const {course}=await seed(request,'Context consent demo');
 const sent:any[]=[];
 await page.route('**/api/tutor/stream',async route=>{
   if(route.request().method()==='POST'){
     sent.push(route.request().postDataJSON());
     const sse=[
       'event: delta\ndata: {"text":"Synthetic feedback"}\n\n',
       'event: done\ndata: {"id":1,"text":"Synthetic feedback","mode":"explain","persona":"standard_tutor","tool_events":[],"proposals":[]}\n\n',
     ].join('');
     await route.fulfill({status:200,headers:{'content-type':'text/event-stream'},body:sse});
   } else await route.continue();
 });
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();
 await page.getByRole('button',{name:'Next concept'}).click();
 await expect(page.locator('.tutor-context strong')).toHaveText('Second concept');
 await expect(page.getByLabel(/Allow sending the current context/)).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Send ↑'})).toBeDisabled();
 await page.getByRole('textbox',{name:'Ask tutor',exact:true}).fill('Why does this matter?');
 expect(sent).toHaveLength(0);
 await expect(page.getByRole('button',{name:'Send ↑'})).toBeEnabled();
 await page.getByRole('button',{name:'Send ↑'}).click();
 await expect.poll(()=>sent.length).toBe(1);
 expect(sent[0].allow_cloud).toBe(true);
 expect(sent[0].excerpt).toContain('Another concept.');
 expect(sent[0].excerpt).not.toContain('Original guide.');
});

test('reader keeps desktop chrome stationary across concept and section changes',async({page,request})=>{
 const {course,module,section}=await seed(request,'Stable reading demo');
 const next=(await (await request.post('/api/modules/'+module+'/sections',{data:{name:'Next section'}})).json()).id;
 await request.put('/api/sections/'+section,{data:{guide:'# Long concept\n\n'+('A long paragraph for scrolling. '.repeat(70)+'\n\n').repeat(12)+'# Short concept\n\nShort.'}});
 await request.put('/api/sections/'+next,{data:{guide:'# New section\n\nStart here.'}});
 await page.setViewportSize({width:1440,height:900});
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();
 const body=page.locator('.reader-body');
 const footer=page.locator('.reader-footer');
 await expect(body).toBeVisible();
 const y=(await footer.boundingBox())!.y;
 await body.evaluate(e=>e.scrollTop=e.scrollHeight);
 await page.getByRole('button',{name:'Next concept'}).click();
 await expect(body.getByText('Short.',{exact:true})).toBeVisible();
 expect(await body.evaluate(e=>e.scrollTop)).toBe(0);
 expect(Math.abs((await footer.boundingBox())!.y-y)).toBeLessThan(3);
 await page.getByRole('button',{name:'Next section →',exact:true}).click();
 await expect(body.getByText('Start here.',{exact:true})).toBeVisible();
 expect(Math.abs((await footer.boundingBox())!.y-y)).toBeLessThan(3);
 expect(await page.evaluate(()=>window.scrollY)).toBe(0);
});
test('source library and course-file upload only appear in Prepare',async({page,request})=>{
 const {course}=await seed(request,'Central ingestion demo');
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();
 await page.getByRole('button',{name:'Manage content',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Source library'})).toHaveCount(0);
 const stageNav=page.locator('main > nav');
 await stageNav.getByRole('button',{name:'Prepare',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Source library'})).toHaveCount(1);
 await stageNav.getByRole('button',{name:'Learn',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Source library'})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Manage content',exact:true})).toBeVisible();
});

test('focused reading keeps multi-line display math intact without splitting concepts',async({page,request})=>{
 const {course,section}=await seed(request,'Display math demo');
 await request.put('/api/sections/'+section,{data:{guide:'# First concept\n\nBefore display math.\n\n$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$\n\n$$\n# 1\nx = 2\n$$\n\nAfter display math.\n\n# Second concept\n\nSecond concept body.'}});
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();
 const reader=page.getByLabel('Reading content');
 await expect(page.getByText('Concept 1 of 2',{exact:true})).toBeVisible();
 await expect(reader.locator('.katex-display').first()).toBeVisible();
 await expect(reader.getByText('Before display math.',{exact:true})).toBeVisible();
 await expect(reader.getByText('After display math.',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Next concept'}).click();
 await expect(page.getByText('Concept 2 of 2',{exact:true})).toBeVisible();
 await expect(reader.getByText('Second concept body.',{exact:true})).toBeVisible();
});

test('CRUD flows edit and delete questions, sections, and learning notes',async({page,request})=>{
 const {course,module}=await seed(request,'CRUD demo');
 await request.post('/api/modules/'+module+'/sections',{data:{name:'Temporary Section'}});
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));

 // Rename course via sidebar Manage course
 await page.locator('.rail-manage summary').click();
 await page.getByLabel('Rename course').fill('CRUD demo renamed');
 await page.getByRole('button',{name:'Rename course',exact:true}).click();
 await expect(page.getByRole('heading',{name:'CRUD demo renamed'})).toBeVisible();

 // Open module and switch to Practice (Assignments)
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();
 const stageNav=page.locator('main > nav');
 await stageNav.getByRole('button',{name:'Practice',exact:true}).click();
 await page.getByRole('button',{name:'Manage content',exact:true}).click();

 // Edit first question and confirm persistence
 await page.getByRole('button',{name:'Edit question',exact:true}).click();
 await page.getByLabel('Edit question reference').fill('Question 1 Updated');
 await page.getByLabel('Edit concept group').fill('Contour Integration');
 await page.getByLabel('Edit question statement').fill('Updated synthetic prompt.');
 await page.getByRole('button',{name:'Save question changes',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Question 1 Updated'})).toBeVisible();
 await expect(page.locator('.question-card').getByText('Updated synthetic prompt.',{exact:true})).toBeVisible();

 // Delete the edited question with two-step confirmation
 await page.getByRole('button',{name:'Delete question Question 1 Updated'}).click();
 await page.getByRole('button',{name:'Confirm delete',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Question 1 Updated'})).toHaveCount(0);
 await expect(page.getByText('Question 1 of 4',{exact:true})).toBeVisible();

 // Create, edit, and delete a learning note in the Tutor sidebar
 const library=page.locator('.tutor-library');
 await library.locator('summary').click();
 await library.getByPlaceholder('Personal note or misconception').fill('Initial misconception note');
 await library.getByRole('button',{name:'Save note',exact:true}).click();
 await expect(library.getByText('Initial misconception note',{exact:true})).toBeVisible();
 await library.getByRole('button',{name:'Edit note',exact:true}).click();
 await library.getByLabel('Edit note text').fill('Refined misconception note');
 await library.getByRole('button',{name:'Save note changes',exact:true}).click();
 await expect(library.getByText('Refined misconception note',{exact:true})).toBeVisible();
 await library.getByRole('button',{name:'Delete note Note'}).click();
 await library.getByRole('button',{name:'Confirm delete',exact:true}).click();
 await expect(library.getByText('Refined misconception note',{exact:true})).toHaveCount(0);

 // Rename and delete a section in Prepare
 await stageNav.getByRole('button',{name:'Prepare',exact:true}).click();
 const tempRow=page.locator('.section-row',{hasText:'Temporary Section'});
 await tempRow.getByRole('button',{name:'Rename',exact:true}).click();
 await page.getByLabel('Rename section').fill('Renamed Section');
 await page.getByRole('button',{name:'Save section name',exact:true}).click();
 await expect(page.locator('.section-row',{hasText:'Renamed Section'})).toBeVisible();
 const renamedRow=page.locator('.section-row',{hasText:'Renamed Section'});
 await renamedRow.getByRole('button',{name:'Delete section Renamed Section'}).click();
 await renamedRow.getByRole('button',{name:'Confirm delete',exact:true}).click();
 await expect(page.locator('.section-row',{hasText:'Renamed Section'})).toHaveCount(0);
});

test('cold-start FSRS sparring checks SymPy answer and logs P0 high-confidence miss to Error Bank',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Sparring FSRS demo'}})).json()).id;
 const mod=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 1'}})).json()).id;
 const sec=(await (await request.post('/api/modules/'+mod+'/sections',{data:{name:'Eigenvalues'}})).json()).id;
 await request.put('/api/sections/'+sec,{data:{guide:'# Eigenvalues\n\nCharacteristic polynomial.'}});
 await request.post('/api/modules/'+mod+'/drills',{
  data:{
   label:'Cold-Start Drill 1',
   group_name:'Eigenvalues',
   statement:'Simplify the derivative of $x^2 + 2x$.',
   solution:'$2x + 2$',
   drill_tier:'derive',
   scaffolding:'stripped',
   answer_type:'Expression',
   expected_answer:'2*x + 2'
  }
 });

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();

 // Open Module 1 via By Module tab (Cold-Start Sparring is default)
 await page.getByRole('tab',{name:/By Module/}).click();
 await page.getByRole('button',{name:'Practice →',exact:true}).click();
 await page.getByRole('button',{name:/Start 1-question review/}).click();

 // Deterministic SymPy verification inside Dojo
 await page.getByLabel('Verify answer').fill('2*(x + 1)');
 await page.getByRole('button',{name:'Check answer',exact:true}).click();
 await expect(page.locator('.dojo-check-box').getByText('Correct',{exact:true})).toBeVisible();

 // Select pre-attempt confidence 5, add mistake note, and record Incorrect -> P0 High-Confidence Miss
 await page.getByRole('button',{name:'Confidence 5 (Mastery)'}).click();
 await page.getByLabel('Mistake note').fill('Assumed symmetry without checking');
 await page.getByRole('button',{name:'Theorem condition missed',exact:true}).click();
 await page.getByRole('button',{name:'Incorrect',exact:true}).click();

 // Finish session and verify summary shows calibration & P0 entry
 await page.getByRole('button',{name:'Save assessment & finish'}).click();
 await expect(page.getByText('P0 High-Confidence Miss: 1',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Exit to Dojo overview'}).click();

 // Open Error Bank tab and confirm P0 entry is populated
 await page.getByRole('tab',{name:/Error Bank/}).click();
 await page.getByRole('button',{name:/P0 only/}).click();
 const ebCard=page.locator('.error-bank-card').first();
 await expect(ebCard).toBeVisible();
 await expect(ebCard.getByText('P0',{exact:true})).toBeVisible();
 await expect(ebCard.getByText('High-Confidence Miss',{exact:true})).toBeVisible();
 await expect(ebCard.getByText('Assumed symmetry without checking')).toBeVisible();
});

test('cross-module interleaved session hides module cues until reveal and survives full reload',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Interleaved demo'}})).json()).id;
 const m1=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module Alpha'}})).json()).id;
 const m2=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module Beta'}})).json()).id;
 await request.post('/api/modules/'+m1+'/drills',{
  data:{
   label:'Problem A',
   group_name:'Laplace Transforms',
   statement:'Solve the initial value problem with step forcing.',
   solution:'Use the Laplace transform.',
   drill_tier:'apply',
   scaffolding:'stripped'
  }
 });
 await request.post('/api/modules/'+m2+'/drills',{
  data:{
   label:'Problem B',
   group_name:'Fourier Series',
   statement:'Expand the periodic square wave on $[-\\pi, \\pi]$.',
   solution:'Compute odd sine Fourier coefficients.',
   drill_tier:'apply',
   scaffolding:'stripped'
  }
 });

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();

 // Start persisted interleaved session from simplified Today hero card (Cold-Start Sparring is default)
 await expect(page.getByRole('heading',{name:"Today's Session"})).toBeVisible();
 await page.getByRole('button',{name:"Start Today's Session →"}).click();

 const card=page.locator('.dojo-player .question-card');
 await expect(page.getByText('Question 1 of 2',{exact:true})).toBeVisible();
 await expect(card.getByText('Module & topic cues hidden',{exact:true})).toBeVisible();
 await expect(card).not.toContainText('Module Alpha');
 await expect(card).not.toContainText('Module Beta');
 await expect(card).not.toContainText('Laplace Transforms');
 await expect(card).not.toContainText('Fourier Series');

 // Full browser reload MUST resume the exact active interleaved session with cues still hidden
 await page.reload();
 await expect(page.getByRole('heading',{name:'Interleaved Multi-Module Practice'})).toBeVisible();
 await expect(page.getByText('Question 1 of 2',{exact:true})).toBeVisible();
 await expect(card.getByText('Module & topic cues hidden',{exact:true})).toBeVisible();
 await expect(card).not.toContainText('Module Alpha');
 await expect(card).not.toContainText('Module Beta');

 // Reveal solution -> real module & topic cues are now shown
 await page.getByRole('button',{name:'Check solution',exact:true}).click();
 await expect(card.getByText('Module & topic cues hidden',{exact:true})).toHaveCount(0);
 await expect(card.locator('.solution-panel')).toBeVisible();
 const cardText=await card.innerText();
 expect(cardText.includes('Module Alpha') || cardText.includes('Module Beta')).toBeTruthy();
 expect(cardText.includes('Laplace Transforms') || cardText.includes('Fourier Series')).toBeTruthy();
});

test('tutor streams SSE reply with SymPy tool badge, applies guide patch diff, and shows sparring zero-hint lock',async({page,request})=>{
 const {course,module,section}=await seed(request,'Streaming tutor demo');
 const patchedGuide='# First concept\n\nClarified guide with $\\int_0^1 x\\,dx = \\frac{1}{2}$.\n\n# Second concept\n\nAnother concept.';
 const proposalPayload={
   id:9001,
   course_id:course,
   module_id:module,
   section_id:section,
   scope:'section:'+section,
   tool_name:'propose_guide_patch',
   status:'pending',
   payload:{
     section_id:section,
     section_name:'Residues',
     before_text:'Original guide.',
     after_text:'Clarified guide with $\\int_0^1 x\\,dx = \\frac{1}{2}$.',
     rationale:'Clarify the integral formula in the first concept.'
   }
 };

 await page.route('**/api/tutor/stream',async route=>{
   const sse=[
     'event: tool_call\ndata: '+JSON.stringify({call_id:'tc1',name:'verify_math',badge:'Verified math via SymPy'})+'\n\n',
     'event: tool_result\ndata: '+JSON.stringify({call_id:'tc1',name:'verify_math',badge:'Verified math via SymPy',summary:'SymPy: Correct',ok:true})+'\n\n',
     'event: proposal\ndata: '+JSON.stringify(proposalPayload)+'\n\n',
     'event: delta\ndata: '+JSON.stringify({text:'SymPy verified the step: '})+'\n\n',
     'event: delta\ndata: '+JSON.stringify({text:'$\\int_0^1 x\\,dx = \\frac{1}{2}$.'})+'\n\n',
     'event: done\ndata: '+JSON.stringify({
       id:501,
       text:'SymPy verified the step: $\\int_0^1 x\\,dx = \\frac{1}{2}$.',
       mode:'explain',
       persona:'standard_tutor',
       tool_events:[{call_id:'tc1',name:'verify_math',badge:'Verified math via SymPy',summary:'SymPy: Correct',ok:true}],
       proposals:[proposalPayload]
     })+'\n\n'
   ].join('');
   await route.fulfill({status:200,headers:{'content-type':'text/event-stream'},body:sse});
 });

 await page.route('**/api/tutor/proposals/9001/resolve',async route=>{
   const body=route.request().postDataJSON();
   if(body.decision==='accept'){
     await request.put('/api/sections/'+section,{data:{guide:patchedGuide}});
     await route.fulfill({json:{...proposalPayload,status:'accepted'}});
   } else {
     await route.fulfill({json:{...proposalPayload,status:'rejected'}});
   }
 });

 // Also verify Model Routing controls in Budget on Today -> Study Plan
 await page.goto('/');
 await page.getByRole('tab',{name:'Study Plan',exact:true}).click();
 await page.getByRole('button',{name:'Budget & usage'}).click();
 await page.getByLabel('Fast tier model').fill('gpt-4o-mini-fast');
 await page.getByLabel('Deep tier model').fill('gpt-4o-deep');
 await page.getByRole('button',{name:'Save model routing'}).click();
 await expect(page.getByText('Model routing saved.')).toBeVisible();

 // Navigate into Courses -> Module 12
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();

 const reader=page.getByLabel('Reading content');
 await expect(reader.getByText('Original guide.',{exact:true})).toBeVisible();

 // Send prompt via streaming SSE endpoint directly without per-session consent checkbox
 await page.getByRole('textbox',{name:'Ask tutor',exact:true}).fill('Verify this integral and suggest a guide note.');
 await page.getByRole('button',{name:'Send ↑'}).click();

 // Verify streamed reply, KaTeX rendering, SymPy tool badge, and diff preview card
 await expect(page.locator('.tutor-answer').getByText(/SymPy verified the step/)).toBeVisible();
 await expect(page.locator('.tool-badge',{hasText:'Verified math via SymPy'})).toBeVisible();
 const diffBox=page.getByLabel('Guide diff preview');
 await expect(diffBox).toBeVisible();
 await expect(diffBox.locator('.diff-del')).toContainText('Original guide.');
 await expect(diffBox.locator('.diff-add')).toContainText('Clarified guide with');

 // Apply guide patch and confirm reading pane updates & survives reload
 await page.getByRole('button',{name:'Apply to Guide',exact:true}).click();
 await expect(page.locator('.proposal-card .proposal-status-badge')).toHaveText('Applied');
 await expect(reader.getByText(/Clarified guide with/)).toBeVisible();
 await page.reload();
 await page.getByRole('button',{name:'Resume learning'}).click();
 await expect(reader.getByText(/Clarified guide with/)).toBeVisible();

 // Switch Sparring Persona to Exam Grader and Cold-Start -> verify zero-hint lock indicator
 const personaSelect=page.getByLabel('Sparring persona');
 await personaSelect.selectOption('exam_grader');
 await expect(page.locator('.zero-hint-lock')).toBeVisible();
 await expect(page.locator('.zero-hint-lock')).toContainText('Zero-hint lock active');
 await expect(page.getByLabel('Tutor response style')).toHaveValue('feedback');

 await personaSelect.selectOption('cold_start_derivation');
 await expect(page.locator('.zero-hint-lock')).toContainText('Module & method cues are stripped');
});

test("dashboard study plan shows plain-English KPIs, review actions, quick practice, and course progress",async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Command Center Physics'}})).json()).id;
 const mod=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 1: Mechanics'}})).json()).id;
 const sec=(await (await request.post('/api/modules/'+mod+'/sections',{data:{name:'Lagrangian Dynamics'}})).json()).id;
 await request.put('/api/sections/'+sec,{data:{guide:'# Euler-Lagrange Equation\n\nAction principle derivation.'}});
 const drill=(await (await request.post('/api/modules/'+mod+'/drills',{
  data:{
   label:'Mechanics Drill 1',
   group_name:'Lagrangian Dynamics',
   statement:'Derive the equation of motion for a simple pendulum.',
   solution:'$\\ddot{\\theta} + (g/l)\\sin\\theta = 0$.',
   drill_tier:'derive',
   scaffolding:'stripped'
  }
 })).json());

 // Log a confident miss with 240s duration (4.0 min practice time)
 const sid=(await (await request.post('/api/modules/'+mod+'/sessions',{data:{quota:1,mode:'cold_start_sparring'}})).json()).id;
 await request.put('/api/sessions/'+sid+'/items/'+drill.id,{
  data:{
   result:'Incorrect',
   confidence_pre:5,
   duration_seconds:240,
   error_tag:'setup_blindness',
   mistake_note:'Dropped generalized coordinate sign in kinetic energy'
  }
 });
 await request.post('/api/sessions/'+sid+'/finish',{data:{outcome:'Needs relearning'}});

 await page.goto('/');
 await page.getByRole('tab',{name:'Study Plan',exact:true}).click();
 await expect(page.getByRole('heading',{name:"Today's Study Plan"})).toBeVisible();
 await expect(page.getByText('Needs Review',{exact:true})).toBeVisible();
 await expect(page.getByText('Due for Practice',{exact:true})).toBeVisible();
 await expect(page.getByText('Confidence Match',{exact:true})).toBeVisible();
 await expect(page.getByText('Practice This Week',{exact:true})).toBeVisible();
 await expect(page.getByTestId('kpi-p0-count')).not.toHaveText('0');
 await expect(page.getByTestId('kpi-wamt')).toContainText('min');
 await expect(page.getByText('Dropped generalized coordinate sign in kinetic energy')).toBeVisible();

 // Course Progress & bottom plain-English panels
 await expect(page.getByRole('heading',{name:'Course Progress'})).toBeVisible();
 const modCard=page.locator('.cc-pipeline-card',{hasText:'Module 1: Mechanics'});
 await expect(modCard).toBeVisible();
 await expect(modCard).toContainText('Ready to Test');
 await expect(modCard).toContainText('topics mastered');
 await expect(modCard).toContainText('urgent fix');
 await expect(page.getByRole('heading',{name:'Confidence & Mastery'})).toBeVisible();
 await expect(page.locator('.cc-trend-row',{hasText:'Command Center Physics'})).toContainText('1 overconfident');
 await expect(page.getByRole('heading',{name:'Weekly Practice & AI Spend'})).toBeVisible();

 // One-click Open Guide from the Urgent review card
 const urgentCard=page.locator('.cc-p0-card',{hasText:'Dropped generalized coordinate sign'}).first();
 await expect(urgentCard.getByText('Urgent',{exact:true})).toBeVisible();
 await urgentCard.getByRole('button',{name:'Open Guide',exact:true}).click();
 const reader=page.getByLabel('Reading content');
 await expect(reader.getByText('Action principle derivation.',{exact:true})).toBeVisible();

 // Return to Today (Study Plan) and launch Quick Practice from header button
 await page.getByRole('button',{name:'Today',exact:true}).click();
 await expect(page.getByRole('heading',{name:"Today's Study Plan"})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Review in Your Courses'})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Ready to Practice'})).toBeVisible();
 await page.getByRole('button',{name:/Start Quick Practice \(\d+\)/}).click();
 await expect(page.locator('.dojo-player .question-card')).toBeVisible();

 // Return to Today (Study Plan) and launch targeted re-test drill in one click
 await page.getByRole('button',{name:'Today',exact:true}).click();
 await expect(page.getByRole('heading',{name:"Today's Study Plan"})).toBeVisible();
 const urgentCardAgain=page.locator('.cc-p0-card',{hasText:'Dropped generalized coordinate sign'}).first();
 await urgentCardAgain.getByRole('button',{name:'Re-test in Dojo →',exact:true}).click();
 await expect(page.locator('.dojo-player .question-card')).toContainText('Derive the equation of motion');
});

test('split-pane source viewer, 3-doc consolidation tabs, and bulk extracted question approval',async({page,request})=>{
 const {course,module,section}=await seed(request,'Ergonomics demo');
 // Upload a valid 1x1 PNG so split-pane viewer and Prepare source selection work cleanly
 const tinyPng=Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
 );
 const uploadRes=await request.post('/api/modules/'+module+'/sources',{
  multipart:{file:{name:'notes-page.png',mimeType:'image/png',buffer:tinyPng}}
 });
 expect(uploadRes.ok()).toBeTruthy();
 const uploadedSourceId=(await uploadRes.json()).id;

 // Mock source AI question extraction so we can test bulk approval + inline editing
 let sourceAiPayload:any=null;
 await page.route('**/api/modules/'+module+'/sources/'+uploadedSourceId+'/ai',async route=>{
  sourceAiPayload=route.request().postDataJSON();
  await route.fulfill({
   json:{
    text:'extracted',
    questions:{
     questions:[
      {label:'HW Bulk 1',statement:'Evaluate $\\int_0^1 x\\,dx$.',group_name:'Residues',uncertainties:[]},
      {label:'HW Bulk 2',statement:'Compute $\\operatorname{Res}(1/z, 0)$.',group_name:'Residues',uncertainties:[]}
     ],
     uncertainties:[]
    },
    usage:{input_tokens:50,output_tokens:40},
    model:'gpt-test'
   }
  });
 });

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();

 // 1. Split-pane Source Viewer toggle in Learn
 await page.getByRole('button',{name:'Source pane',exact:true}).click();
 const viewer=page.getByLabel('Original source viewer');
 await expect(viewer).toBeVisible();
 await expect(viewer.locator('img.source-viewer-image')).toBeVisible();
 await page.getByRole('button',{name:'Hide source',exact:true}).click();
 await expect(viewer).toHaveCount(0);

 // 2. 3-Document Consolidation tabs in Review
 const stageNav=page.locator('main > nav');
 await stageNav.getByRole('button',{name:'Review',exact:true}).click();
 await expect(page.getByRole('button',{name:'Download Package (.zip)'})).toBeVisible();
 const docPreview=page.getByLabel('Export document preview');
 await expect(docPreview).toContainText('Instructional guide');
 await page.getByRole('tab',{name:'Worked Problems'}).click();
 const workedSheet=page.getByLabel('Worked Problems Math-First View');
 await expect(workedSheet).toBeVisible();
 await expect(workedSheet).toContainText('Question 1');
 await workedSheet.getByRole('button',{name:'Raw Markdown',exact:true}).click();
 await expect(docPreview).toContainText('Worked problem companion');
 await expect(docPreview).toContainText('Question 1');
 await workedSheet.getByRole('button',{name:'Math-First',exact:true}).click();
 await page.getByRole('tab',{name:'Exam Reference'}).click();
 await expect(docPreview).toContainText('Exam reference guide');
 await expect(docPreview).toContainText('Dojo Gate readiness checklist');
 await page.getByRole('tab',{name:'Package Index'}).click();
 await expect(docPreview).toContainText('Module package index');

 // 3. Bulk extracted-question approval with inline edit in Prepare (no consent checkbox needed)
 await stageNav.getByRole('button',{name:'Prepare',exact:true}).click();
 await expect(page.getByLabel(/Allow explicitly requested AI calls/)).toHaveCount(0);
 await page.getByLabel('Select source').selectOption(String(uploadedSourceId));
 await page.getByLabel('Source task').selectOption('questions');
 await page.getByRole('button',{name:'Extract original questions'}).click();
 await expect(page.getByRole('heading',{name:'Review extracted questions'})).toBeVisible();
 expect(sourceAiPayload?.allow_cloud).toBe(true);
 await page.getByLabel('Reference 1').fill('HW Bulk 1 Edited');
 await page.getByRole('button',{name:'Approve Selected (2)'}).click();
 await expect(page.getByText('Approved 2 extracted questions.')).toBeVisible();

 // Confirm bulk-approved questions persisted in backend
 const updatedMod=(await (await request.get('/api/modules/'+module)).json());
 const labels=updatedMod.questions.map((q:any)=>q.label);
 expect(labels).toContain('HW Bulk 1 Edited');
 expect(labels).toContain('HW Bulk 2');
});

test('simplified Dojo Today view and closed-loop Course Review Task with Dojo re-verify auto-close',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Closed-Loop Analysis'}})).json()).id;
 const m1=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 1: Series'}})).json()).id;
 const m2=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 2: Residues'}})).json()).id;
 const s1=(await (await request.post('/api/modules/'+m1+'/sections',{data:{name:'Laurent Series'}})).json()).id;
 const s2a=(await (await request.post('/api/modules/'+m2+'/sections',{data:{name:'Poles Overview'}})).json()).id;
 const s2b=(await (await request.post('/api/modules/'+m2+'/sections',{data:{name:'Residue Formula'}})).json()).id;
 await request.put('/api/sections/'+s1,{data:{guide:'# Laurent Series\n\nExpand around isolated singularities.'}});
 await request.put('/api/sections/'+s2a,{data:{guide:'# Poles Overview\n\nClassify isolated singularities.'}});
 await request.put('/api/sections/'+s2b,{data:{guide:'# Residue Formula\n\nCheck pole order before computing the residue.'}});

 const preConcept=(await (await request.post('/api/courses/'+course+'/concepts',{
  data:{title:'Laurent Series',module_id:m1,guide_section_id:s1}
 })).json());
 const depConcept=(await (await request.post('/api/courses/'+course+'/concepts',{
  data:{title:'Residue Formula',module_id:m2,guide_section_id:s2b,prerequisites:[preConcept.id]}
 })).json());

 await request.post('/api/modules/'+m2+'/drills',{
  data:{
   label:'Residue Cold-Start 1',
   group_name:'Residue Formula',
   statement:'Compute $\\operatorname{Res}(e^z/z^2, 0)$.',
   solution:'$1$',
   drill_tier:'derive',
   scaffolding:'stripped',
   concept_id:depConcept.id
  }
 });
 await request.post('/api/modules/'+m2+'/drills',{
  data:{
   label:'Residue Cold-Start 2',
   group_name:'Residue Formula',
   statement:'Compute $\\operatorname{Res}(1/z^2, 0)$.',
   solution:'$0$',
   drill_tier:'apply',
   scaffolding:'stripped',
   concept_id:depConcept.id
  }
 });

 // 1. Visit simplified Practice Dojo Today view
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();

 await expect(page.getByRole('tab',{name:'Today',exact:true})).toHaveAttribute('aria-selected','true');
 await expect(page.locator('.dojo-today-hero')).toHaveCount(1);
 await expect(page.getByRole('heading',{name:"Today's Session"})).toBeVisible();
 await expect(page.locator('details.dojo-customize')).not.toHaveAttribute('open','');
 await expect(page.getByText('RECOMMENDED PRACTICE')).toHaveCount(0);

 // 2. Switch to By Module tab, launch Module 2, and log a P0 high-confidence miss
 await page.getByRole('tab',{name:/By Module/}).click();
 const modRow=page.locator('.dojo-module-row',{hasText:'Module 2: Residues'});
 await expect(modRow).toBeVisible();
 await expect(modRow.getByText('Artifacts Ready',{exact:true})).toBeVisible();
 await modRow.getByRole('button',{name:'Practice →',exact:true}).click();
 await page.getByRole('button',{name:/Start 2-question review/}).click();

 await page.getByRole('button',{name:'Confidence 5 (Mastery)'}).click();
 await page.getByLabel('Mistake note').fill('Missed pole order before residue formula');
 await page.getByRole('button',{name:'Theorem condition missed',exact:true}).click();
 await page.getByRole('button',{name:'Incorrect',exact:true}).click();
 await page.getByRole('button',{name:'Skipped',exact:true}).click();
 await page.getByRole('button',{name:'Save assessment & finish'}).click();
 await expect(page.getByText('Review complete!',{exact:true})).toBeVisible();

 // 3. Switch to Coursework -> verify badge + Review Tasks strip in Learn
 await page.getByRole('button',{name:/Coursework/}).click();
 const mod2Nav=page.locator('aside .module-node',{hasText:'Module 2: Residues'});
 await expect(mod2Nav.getByText('1 P0',{exact:true})).toBeVisible();
 await mod2Nav.getByRole('button',{name:/Module 2: Residues/}).click();

 const strip=page.getByLabel('From Dojo review tasks');
 await expect(strip).toBeVisible();
 await expect(strip).toContainText('Missed pole order before residue formula');
 await expect(strip).toContainText('Weak upstream prerequisite: Laurent Series');

 // 4. Click Open Guide Section -> jumps to Residue Formula section & pre-loads AI Tutor remediation
 await strip.getByRole('button',{name:'Open Guide Section',exact:true}).click();
 const reader=page.getByLabel('Reading content');
 await expect(reader.getByText('Check pole order before computing the residue.',{exact:true})).toBeVisible();
 const remBanner=page.getByLabel('Dojo remediation context');
 await expect(remBanner).toBeVisible();
 await expect(remBanner).toContainText('Missed pole order before residue formula');
 await expect(page.getByRole('textbox',{name:'Ask tutor',exact:true})).toHaveValue(/Missed pole order before residue formula/);

 // 5. Confirm Review Tasks strip is also visible in Review stage, then click Re-verify in Dojo ->
 await page.locator('main > nav').getByRole('button',{name:'Review',exact:true}).click();
 await expect(page.getByLabel('From Dojo review tasks')).toBeVisible();
 await page.getByLabel('From Dojo review tasks').getByRole('button',{name:'Re-verify in Dojo →',exact:true}).click();

 // 6. Pass the focused 2-question verification drill -> auto-closes Review Task!
 await expect(page.getByText('Re-verify drill',{exact:true})).toBeVisible();
 await expect(page.getByText('Question 1 of 2',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Confidence 4 (Confident)'}).click();
 await page.getByRole('button',{name:'Independent',exact:true}).click();
 await page.getByRole('button',{name:'Confidence 4 (Confident)'}).click();
 await page.getByRole('button',{name:'Independent',exact:true}).click();
 await page.getByRole('button',{name:'Save assessment & finish'}).click();

 await expect(page.getByText('Review task verified & closed!',{exact:true})).toBeVisible();

 // 7. Return to Coursework -> Review Task strip & P0 badge are gone!
 await page.getByRole('button',{name:/Coursework/}).click();
 await expect(page.getByLabel('From Dojo review tasks')).toHaveCount(0);
 await expect(page.locator('aside .module-node',{hasText:'Module 2: Residues'}).getByText('1 P0',{exact:true})).toHaveCount(0);
});

test('Concepts tab redesign: search/filter/sort, compact module gate chips, prerequisite navigation, inline edit, and Manage toggle',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Concepts Redesign Demo'}})).json()).id;
 const m1=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 1: Foundations'}})).json()).id;
 const m2=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 2: Applications'}})).json()).id;
 const s1=(await (await request.post('/api/modules/'+m1+'/sections',{data:{name:'Basis & Span'}})).json()).id;
 const s2=(await (await request.post('/api/modules/'+m2+'/sections',{data:{name:'Eigenvalue Methods'}})).json()).id;
 await request.put('/api/sections/'+s1,{data:{guide:'# Basis & Span\n\nLinear independence and spanning sets.'}});
 await request.put('/api/sections/'+s2,{data:{guide:'# Eigenvalue Methods\n\nCharacteristic polynomials and diagonalization.'}});

 // Create a 3-node prerequisite chain: Vector Spaces (mastered) -> Linear Maps (learning) -> Diagonalization (decayed)
 const cBase=(await (await request.post('/api/courses/'+course+'/concepts',{
  data:{title:'Vector Spaces',description:'Axioms of linear spaces.',module_id:m1,guide_section_id:s1}
 })).json());
 const cMid=(await (await request.post('/api/courses/'+course+'/concepts',{
  data:{title:'Linear Maps',description:'Kernel and range transformations.',module_id:m1,prerequisites:[cBase.id]}
 })).json());
 const cAdv=(await (await request.post('/api/courses/'+course+'/concepts',{
  data:{title:'Diagonalization',description:'Eigenbasis decomposition.',module_id:m2,prerequisites:[cMid.id]}
 })).json());

 await request.patch('/api/concepts/'+cBase.id,{data:{mastery_score:4.5,stripped_passed:true}});
 await request.patch('/api/concepts/'+cMid.id,{data:{mastery_score:2.5}});
 await request.patch('/api/concepts/'+cAdv.id,{data:{mastery_score:1.5,decay_flag:true}});

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();
 await page.getByRole('tab',{name:/Concepts/}).click();

 const panel=page.getByLabel('Concept Mastery and Prerequisites');
 await expect(panel).toBeVisible();

 // 1. Top summary pulse & tucked + Manage authoring drawer (closed by default)
 await expect(panel.locator('.concept-pulse')).toContainText('3 concepts');
 await expect(panel.locator('.concept-pulse')).toContainText('1 decayed');
 await expect(panel.locator('.concept-pulse')).toContainText('1 mastered');
 await expect(panel.locator('#concept-manage-drawer')).toHaveCount(0);

 await panel.getByRole('button',{name:'+ Manage',exact:true}).click();
 await expect(panel.locator('#concept-manage-drawer')).toBeVisible();
 await expect(panel.getByText('Add concept node & prerequisite edges')).toBeVisible();
 await panel.getByRole('button',{name:'Close Manage',exact:true}).click();
 await expect(panel.locator('#concept-manage-drawer')).toHaveCount(0);

 // 2. Compact module gate chips above the fold -> click chip filters to module & expands full checklist
 const gateStrip=panel.getByLabel('Module Dojo Gate overview');
 await expect(gateStrip).toBeVisible();
 await expect(panel.locator('.dojo-gate-card')).toHaveCount(0);
 await gateStrip.getByRole('button',{name:/Module 2: Applications/}).click();
 await expect(panel.locator('.dojo-gate-card')).toHaveCount(1);
 await expect(panel.locator('.dojo-gate-card')).toContainText('Zero active decay flags (1)');
 await expect(panel.locator('.concept-item')).toHaveCount(1);
 await expect(panel.locator('.concept-item').first()).toContainText('Diagonalization');

 // Return to All modules
 await panel.locator('.dojo-gate-card').getByRole('button',{name:'All modules',exact:true}).click();
 await expect(gateStrip).toBeVisible();
 await expect(panel.locator('.concept-item')).toHaveCount(3);

 // 3. Sort by Prerequisite order -> foundational Vector Spaces -> Linear Maps -> Diagonalization
 await panel.getByLabel('Sort concepts',{exact:true}).selectOption('prereq');
 const orderedTitles=await panel.locator('.concept-row-title').allInnerTexts();
 expect(orderedTitles).toEqual(['Vector Spaces','Linear Maps','Diagonalization']);

 // 4. Status filter pill (Needs Attention) & Search input
 await panel.getByRole('button',{name:'Needs Attention',exact:true}).click();
 await expect(panel.locator('.concept-item')).toHaveCount(1);
 await expect(panel.locator('.concept-row-title').first()).toHaveText('Diagonalization');

 await panel.getByRole('button',{name:'All',exact:true}).click();
 await panel.getByLabel('Search concepts',{exact:true}).fill('Kernel');
 await expect(panel.locator('.concept-item')).toHaveCount(1);
 await expect(panel.locator('.concept-row-title').first()).toHaveText('Linear Maps');

 // 5. Expand Linear Maps and click Unlocks (dependent) pill -> clears search, expands & highlights Diagonalization
 const midRow=panel.locator(`.concept-item[data-concept-id="${cMid.id}"]`);
 await midRow.getByRole('button',{name:'Details ▾',exact:true}).click();
 const midInspector=panel.getByLabel('Linear Maps details');
 await expect(midInspector).toContainText('Unlocks (dependents):');
 await midInspector.getByRole('button',{name:/Diagonalization/}).click();

 await expect(panel.getByLabel('Search concepts',{exact:true})).toHaveValue('');
 const advRow=panel.locator(`.concept-item[data-concept-id="${cAdv.id}"]`);
 await expect(advRow).toHaveClass(/is-expanded/);
 await expect(advRow).toHaveClass(/is-highlighted/);
 const advInspector=panel.getByLabel('Diagonalization details');
 await expect(advInspector).toBeVisible();
 await expect(advInspector).toContainText('Prerequisites (builds on):');

 // Click prerequisite pill -> jumps back to Linear Maps and highlights it
 await advInspector.getByRole('button',{name:/Linear Maps/}).click();
 await expect(midRow).toHaveClass(/is-highlighted/);

 // 6. Inline Edit on Diagonalization: update description & link guide section -> persists across reload
 await advInspector.getByRole('button',{name:'Edit',exact:true}).click();
 const editForm=advInspector.getByLabel('Edit Diagonalization');
 await editForm.getByLabel('Edit concept description').fill('Decompose matrix via eigenvectors and verify algebraic multiplicity.');
 await editForm.getByLabel('Edit linked guide section').selectOption(String(s2));
 await editForm.getByRole('button',{name:'Save changes',exact:true}).click();

 await expect(advInspector).toContainText('Decompose matrix via eigenvectors and verify algebraic multiplicity.');
 await expect(advInspector.getByRole('button',{name:'Open Guide Section',exact:true})).toBeVisible();
 await expect(advInspector).toContainText('Eigenvalue Methods');

 // Reload page and verify persisted changes
 await page.reload();
 await page.getByRole('tab',{name:/Concepts/}).click();
 const diagAfterReload=page.locator(`.concept-item[data-concept-id="${cAdv.id}"]`);
 await diagAfterReload.getByRole('button',{name:'Details ▾',exact:true}).click();
 await expect(page.getByLabel('Diagonalization details')).toContainText('Decompose matrix via eigenvectors and verify algebraic multiplicity.');
 await expect(page.getByLabel('Diagonalization details').getByRole('button',{name:'Open Guide Section',exact:true})).toBeVisible();
});

function crc32(buf:Uint8Array):number{
 let c=0xffffffff;
 for(let i=0;i<buf.length;i++){
  c^=buf[i];
  for(let k=0;k<8;k++) c=(c>>>1)^(0xedb88320&-(c&1));
 }
 return (c^0xffffffff)>>>0;
}

function buildStoredZip(files:{name:string;data:Buffer}[]):Buffer{
 const locals:Buffer[]=[];
 const centrals:Buffer[]=[];
 let offset=0;
 for(const file of files){
  const nameBuf=Buffer.from(file.name,'utf8');
  const crc=crc32(file.data);
  const local=Buffer.alloc(30+nameBuf.length);
  local.writeUInt32LE(0x04034b50,0);
  local.writeUInt16LE(20,4);
  local.writeUInt16LE(0,6);
  local.writeUInt16LE(0,8);
  local.writeUInt16LE(0,10);
  local.writeUInt16LE(0,12);
  local.writeUInt32LE(crc,14);
  local.writeUInt32LE(file.data.length,18);
  local.writeUInt32LE(file.data.length,22);
  local.writeUInt16LE(nameBuf.length,26);
  local.writeUInt16LE(0,28);
  nameBuf.copy(local,30);
  locals.push(local,file.data);

  const central=Buffer.alloc(46+nameBuf.length);
  central.writeUInt32LE(0x02014b50,0);
  central.writeUInt16LE(20,4);
  central.writeUInt16LE(20,6);
  central.writeUInt16LE(0,8);
  central.writeUInt16LE(0,10);
  central.writeUInt16LE(0,12);
  central.writeUInt16LE(0,14);
  central.writeUInt32LE(crc,16);
  central.writeUInt32LE(file.data.length,20);
  central.writeUInt32LE(file.data.length,24);
  central.writeUInt16LE(nameBuf.length,28);
  central.writeUInt16LE(0,30);
  central.writeUInt16LE(0,32);
  central.writeUInt16LE(0,34);
  central.writeUInt16LE(0,36);
  central.writeUInt32LE(0,38);
  central.writeUInt32LE(offset,42);
  nameBuf.copy(central,46);
  centrals.push(central);
  offset+=local.length+file.data.length;
 }
 const centralBuf=Buffer.concat(centrals);
 const end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50,0);
 end.writeUInt16LE(0,4);
 end.writeUInt16LE(0,6);
 end.writeUInt16LE(files.length,8);
 end.writeUInt16LE(files.length,10);
 end.writeUInt32LE(centralBuf.length,12);
 end.writeUInt32LE(offset,16);
 end.writeUInt16LE(0,20);
 return Buffer.concat([...locals,centralBuf,end]);
}

test('Slice 8: ChatGPT module-bundle.zip v2 prompt, preview/approve, inline images, Dojo isolation, and Mode D exam reference',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Bundle Import E2E'}})).json()).id;
 const mod1=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 1: Foundations'}})).json()).id;
 await request.post('/api/courses/'+course+'/concepts',{data:{title:'Laurent Series',slug:'laurent-series',module_id:mod1}});
 const mod2=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 4: Residue Calculus'}})).json()).id;

 const png1x1=Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
 );
 const manifest={
  schema_version:2,
  course:'Bundle Import E2E',
  module:{
   name:'Module 4: Residue Calculus',
   overview_markdown:'Residue calculus overview.',
   learning_objectives:['Compute residues at simple poles'],
  },
  assets:[
   {filename:'assets/contour-diagram.png',role:'diagram',caption:'Contour diagram'},
  ],
  sections:[
   {
    name:'6.1 Residue Theorem',
    assigned_problems:['6.1.1'],
    guide_markdown:'# Cauchy Residue Theorem\n\nCompute residues inside the contour.\n\n![Contour diagram](assets/contour-diagram.png)',
    exercises:[
     {label:'6.1.1',statement:'Compute Res(1/(z-1), 1).',anchor:'p. 214',answer_type:'Exact',expected_answer:'1',solution:'Limit is 1.'},
    ],
   },
  ],
  concepts:[
   {
    slug:'cauchy-residue-theorem',
    title:'Cauchy Residue Theorem',
    description:'Closed contour integrals via residues.',
    guide_section:'6.1 Residue Theorem',
    prerequisites:['laurent-series'],
   },
  ],
  original_questions:[
   {
    stable_id:'Module 04 — Homework 04 — Question 01',
    label:'HW 4 Q1',
    source:'Homework',
    group_name:'Cauchy Residue Theorem',
    concept:'cauchy-residue-theorem',
    source_file:'assets/contour-diagram.png',
    statement:'Original HW question with blurred upper limit.',
    solution:'Answer is 2*pi*i.',
    answer_provenance:'disputed',
    uncertainties:['Upper limit slightly blurred in screenshot'],
   },
  ],
  sparring_drills:[
   {
    label:'Cold-Start Residue Drill',
    concept:'cauchy-residue-theorem',
    group_name:'Cauchy Residue Theorem',
    drill_tier:'apply',
    scaffolding:'stripped',
    statement:'Evaluate contour integral of 1/(z-2) on |z|=3 without method hints.',
    solution:'Simple pole z=2 is inside |z|=3, residue is 1, answer 2*pi*i.',
    rubric_checkpoints:['Checks pole lies inside |z|=3','Multiplies residue by 2*pi*i'],
   },
  ],
  exam_reference:[
   {
    problem_type:'Closed Contour Integral via Residues',
    concept:'cauchy-residue-theorem',
    cue:'Closed contour with isolated poles',
    key_formula:'$$\\oint_C f(z)\\,dz = 2\\pi i \\sum \\operatorname{Res}(f, z_j)$$',
    conditions:'$f$ analytic inside/on $C$ except finitely many interior poles; $+2\\pi i$ CCW.',
    annotated_steps:[
     {
      math:'$\\oint_{|z|=2} \\frac{1}{z-1}\\,dz \\implies z_0 = 1,\\; |1| < 2$',
      why:'Locate poles and keep only interior singularities',
     },
     {
      math:'$\\operatorname{Res}(f, 1) = \\lim_{z\\to 1}(z-1)\\frac{1}{z-1} = 1 \\implies 2\\pi i(1) = 2\\pi i$',
      why:'Evaluate simple-pole residue and multiply by $2\\pi i$',
     },
    ],
    common_trap_check:'Including poles outside the contour.',
   },
   {
    problem_type:'Legacy Laurent Pole Classification',
    concept:'cauchy-residue-theorem',
    when_you_see_it:'A verbose legacy essay describing when you encounter an isolated singularity in a meromorphic function.',
    what_it_means:'The principal part of the Laurent series classifies removable, pole, and essential singularities.',
    key_formula:'$$f(z) = \\sum_{n=-\\infty}^{\\infty} a_n (z - z_0)^n$$',
    do_this_in_order:['Expand f(z) around z_0.','Count negative-power terms in the principal part.'],
    worked_example:'For $\\frac{\\sin z}{z} = 1 - \\frac{z^2}{6} + \\cdots$, no negative powers $\\implies$ removable.',
    common_trap_check:'Checking the center $z_0$ rather than expanding around $0$ by habit.',
   },
  ],
  uncertainties:['Verify HW 4 Q1 screenshot upper limit before approving'],
 };

 const zipBuf=buildStoredZip([
  {name:'manifest.json',data:Buffer.from(JSON.stringify(manifest),'utf8')},
  {name:'assets/contour-diagram.png',data:png1x1},
 ]);

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 4: Residue Calculus',exact:false}).first().click();

 const stageNav=page.locator('main > nav');
 await stageNav.getByRole('button',{name:'Prepare',exact:true}).click();

 const importPanel=page.getByLabel('Import from ChatGPT or Bundle');
 await expect(importPanel).toBeVisible();

 // 1. Preview interpolated ChatGPT prompt
 await importPanel.getByRole('button',{name:'Preview / Download Prompt (.md)'}).click();
 const promptBox=importPanel.getByLabel('ChatGPT prompt preview');
 await expect(promptBox).toContainText('Bundle Import E2E');
 await expect(promptBox).toContainText('Module 4: Residue Calculus');
 await expect(promptBox).toContainText('laurent-series');
 await importPanel.getByRole('button',{name:'Hide Prompt Preview'}).click();

 // 2. Upload real module-bundle.zip & inspect Preview & Approve
 await importPanel.getByLabel('Upload bundle zip or manifest json').setInputFiles({
  name:'module-bundle.zip',
  mimeType:'application/zip',
  buffer:zipBuf,
 });
 await importPanel.getByRole('button',{name:'Preview Bundle →'}).click();

 const previewCard=importPanel.getByLabel('Bundle preview and approval');
 await expect(previewCard).toBeVisible();
 await expect(previewCard.getByLabel('Bundle item counts')).toContainText('1 sections');
 await expect(previewCard.getByLabel('Bundle item counts')).toContainText('1 original HW/quiz');
 await expect(previewCard.getByLabel('Bundle item counts')).toContainText('1 sparring drills');
 await expect(previewCard.getByLabel('Bundle item counts')).toContainText('2 Mode D exam ref');

 // Verify Exam Reference preview tab renders Math | Why steps cleanly
 await previewCard.getByRole('tab',{name:/Exam Reference/}).click();
 await expect(previewCard).toContainText('Closed Contour Integral via Residues');
 await expect(previewCard).toContainText('Locate poles and keep only interior singularities');

 const alertBox=previewCard.getByLabel('Uncertainties and provenance review');
 await expect(alertBox).toContainText('Disputed answer key');
 await expect(alertBox).toContainText('Upper limit slightly blurred');

 // 3. Edit the uncertain original HW question inline before approving
 await previewCard.getByRole('tab',{name:/Original HW/}).click();
 await previewCard.getByRole('button',{name:'Edit',exact:true}).click();
 await previewCard.getByLabel('Edit preview question statement 1').fill('Verified original HW 4 Q1 statement.');
 await previewCard.getByLabel('Edit preview question provenance 1').selectOption('independently_verified');
 await previewCard.getByRole('button',{name:'Done editing',exact:true}).click();

 // 4. Approve & Import
 await previewCard.getByRole('button',{name:'Approve & Import into Module →'}).click();
 await expect(importPanel.getByRole('status')).toContainText('Bundle imported cleanly');

 // 5. Verify rewritten inline image renders in Learn
 await stageNav.getByRole('button',{name:'Learn',exact:true}).click();
 const reader=page.getByLabel('Reading content');
 await expect(reader.getByText('Compute residues inside the contour.')).toBeVisible();
 const img=reader.locator('img[alt="Contour diagram"]');
 await expect(img).toBeVisible();
 await expect(img).toHaveAttribute('src',/\/api\/sources\/\d+\/file/);

 // 6. Verify Math-First Exam Reference Cheat Sheet renders in Review -> Exam Reference
 await stageNav.getByRole('button',{name:'Review',exact:true}).click();
 await page.getByRole('tab',{name:'Exam Reference',exact:true}).click();
 const cheatSheet=page.getByLabel('Exam Reference Cheat Sheet');
 await expect(cheatSheet).toBeVisible();

 // Quick Formula Index at top
 const quickIndex=cheatSheet.getByLabel('Quick Formula Index');
 await expect(quickIndex).toBeVisible();
 await expect(quickIndex).toContainText('Closed Contour Integral via Residues');
 await expect(quickIndex).toContainText('Legacy Laurent Pole Classification');

 // Math-first card: Formula + Conditions + two-column Math | Why table + 1-line trap
 const mathCard=cheatSheet.locator('.exam-card',{hasText:'Closed Contour Integral via Residues'});
 await expect(mathCard).toContainText('Closed contour with isolated poles');
 await expect(mathCard.locator('.exam-formula-box')).toContainText('Conditions');
 const stepsTable=mathCard.getByLabel('Annotated steps for Closed Contour Integral via Residues');
 await expect(stepsTable).toBeVisible();
 await expect(stepsTable.locator('thead')).toContainText('Math');
 await expect(stepsTable.locator('thead')).toContainText('Why');
 await expect(stepsTable).toContainText('Locate poles and keep only interior singularities');
 await expect(stepsTable).toContainText('Evaluate simple-pole residue and multiply by');
 await expect(mathCard.locator('.exam-trap-line')).toContainText('Including poles outside the contour.');

 // Legacy card: Formula + Worked Math + Trap up front; verbose prose tucked in collapsed <details>
 const legacyCard=cheatSheet.locator('.exam-card',{hasText:'Legacy Laurent Pole Classification'});
 await expect(legacyCard.locator('.exam-legacy-worked')).toContainText('Worked Math');
 await expect(legacyCard.locator('.exam-trap-line')).toContainText('Checking the center');
 const legacyDetails=legacyCard.locator('details.exam-legacy-notes');
 await expect(legacyDetails).toBeVisible();
 await expect(legacyDetails).not.toHaveAttribute('open','');
 await expect(legacyDetails.locator('.exam-legacy-notes-body')).toBeHidden();
 await legacyDetails.locator('summary').click();
 await expect(legacyDetails).toHaveAttribute('open','');
 await expect(legacyDetails.locator('.exam-legacy-notes-body')).toContainText('verbose legacy essay');

 // Raw Markdown toggle inspects exam-reference.md with | Math | Why |
 await cheatSheet.getByRole('button',{name:'Raw Markdown',exact:true}).click();
 const rawPreview=cheatSheet.getByLabel('Export document preview');
 await expect(rawPreview).toContainText('## Formula & Conditions Quick Table');
 await expect(rawPreview).toContainText('| Math | Why |');
 await cheatSheet.getByRole('button',{name:'Cheat Sheet',exact:true}).click();
 await expect(quickIndex).toBeVisible();

 // 7. Verify Practice Dojo: Original HW Bank vs Cold-Start Sparring isolation + Concept in Concepts tab
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();
 await page.getByRole('tab',{name:/Concepts/}).click();
 await expect(page.getByLabel('Concept Mastery and Prerequisites')).toContainText('Cauchy Residue Theorem');

 await page.getByRole('tab',{name:/By Module/}).click();
 const modRow=page.locator('.dojo-module-row',{hasText:'Module 4: Residue Calculus'});
 await modRow.getByRole('button',{name:'Practice →',exact:true}).click();

 // Original HW/Quiz Bank shows edited original question with verified provenance
 await page.getByRole('button',{name:/Original HW\/Quiz Bank/}).click();
 await page.getByRole('button',{name:/Start \d+-question review/}).click();
 await expect(page.locator('.dojo-player .question-card')).toContainText('Verified original HW 4 Q1 statement.');
 await expect(page.locator('.dojo-player .question-card')).toContainText('Independently verified');
 await expect(page.locator('.dojo-player .question-card')).not.toContainText('Cold-Start Residue Drill');
 await page.getByRole('button',{name:'Independent',exact:true}).click();
 await page.getByRole('button',{name:'Save assessment & finish'}).click();
 await page.getByRole('button',{name:'Exit to Dojo overview'}).click();

 // Cold-Start Sparring shows the stripped sparring drill
 await page.getByRole('tab',{name:/By Module/}).click();
 await modRow.getByRole('button',{name:'Practice →',exact:true}).click();
 await page.getByRole('button',{name:/Cold-Start FSRS Sparring/}).click();
 await page.getByRole('button',{name:/Start \d+-question review/}).click();
 await expect(page.locator('.dojo-player .question-card')).toContainText('Cold-Start Residue Drill');
 await expect(page.locator('.dojo-player .question-card')).toContainText('Stripped cold-start');
});

test('Slice 9: laptop Learn reader + Focus Mode, GFM & collapsed pipe tables, and interactive section-linked Quiz/HW cards',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Calculus III Slice 9'}})).json()).id;
 const mod=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 10 — Multiple Integrals'}})).json()).id;

 const png1x1=Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
 );
 const collapsedTable='| Pattern | Start with | Key identity | |---|---|---| | $\\sqrt{a^2-x^2}$ | $x = a\\sin\\theta$ | $1 - \\sin^2\\theta = \\cos^2\\theta$ | | $\\sqrt{a^2+x^2}$ | $x = a\\tan\\theta$ | $1 + \\tan^2\\theta = \\sec^2\\theta$ |';
 const standardTable='| Region | Outer limits | Inner limits |\n| --- | --- | --- |\n| Type I | $a \\le x \\le b$ | $g_1(x) \\le y \\le g_2(x)$ |\n| Type II | $c \\le y \\le d$ | $h_1(y) \\le x \\le h_2(y)$ |';
 const manifest={
  schema_version:2,
  course:'Calculus III Slice 9',
  module:{name:'Module 10 — Multiple Integrals'},
  assets:[
   {filename:'assets/quiz-q01.png',role:'quiz_screenshot',caption:'Quiz 1 Q1 original screenshot'},
  ],
  sections:[
   {
    name:'15.1 Double Integrals over Rectangles',
    guide_markdown:`# 15.1 Double Integrals\n\n## Collapsed Reference Table\n\n${collapsedTable}\n\n## Standard GFM Table\n\n${standardTable}`,
   },
  ],
  concepts:[
   {
    slug:'double-integrals-rectangles',
    title:'Double Integrals over Rectangles',
    guide_section:'15.1 Double Integrals over Rectangles',
   },
  ],
  original_questions:[
   {
    stable_id:'Module 10 — Quiz 01 — Question 01',
    label:'Quiz 1 Q1',
    source:'Quiz',
    group_name:'Double Integrals over Rectangles',
    concept:'double-integrals-rectangles',
    section:'15.1 Double Integrals over Rectangles',
    source_file:'assets/quiz-q01.png',
    statement:'Evaluate the double integral $\\iint_R (2x + y)\\,dA$ over $R = [0,2] \\times [0,1]$.',
    solution:'**GIVEN / FIND**\nRectangle $R = [0,2] \\times [0,1]$.\n\n**ANSWER**\nThe integral evaluates to $5$.',
    answer_provenance:'independently_verified',
    uncertainties:['Verify grid tick mark spacing on screenshot'],
   },
  ],
 };

 const zipBuf=buildStoredZip([
  {name:'manifest.json',data:Buffer.from(JSON.stringify(manifest),'utf8')},
  {name:'assets/quiz-q01.png',data:png1x1},
 ]);

 // Import via API so test focuses cleanly on Slice 9 Learn reader UX
 const prevRes=await request.post('/api/modules/'+mod+'/bundle/preview',{
  multipart:{file:{name:'module-bundle.zip',mimeType:'application/zip',buffer:zipBuf}},
 });
 expect(prevRes.ok()).toBeTruthy();
 const previewId=(await prevRes.json()).preview_id;
 const impRes=await request.post('/api/modules/'+mod+'/bundle/import',{data:{preview_id:previewId}});
 expect(impRes.ok()).toBeTruthy();

 // Standard laptop viewport 1280x800
 await page.setViewportSize({width:1280,height:800});
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 10 — Multiple Integrals',exact:false}).first().click();

 // 1. Spacious laptop reader height BEFORE Focus Mode
 const readerBody=page.locator('.reader-body');
 await expect(readerBody).toBeVisible();
 const normalBox=(await readerBody.boundingBox())!;
 expect(normalBox.height).toBeGreaterThanOrEqual(450);

 // 2. Collapsed single-line pipe table renders as a real HTML <table> with KaTeX
 await expect(readerBody.locator('table')).toHaveCount(1);
 await expect(readerBody.locator('table thead th')).toHaveText(['Pattern','Start with','Key identity']);
 await expect(readerBody.locator('table tbody tr')).toHaveCount(2);
 await expect(readerBody.locator('table .katex').first()).toBeVisible();

 // Advance to Concept 2 to verify standard multi-line GFM table AND section-linked Quiz card
 await page.getByRole('button',{name:'Next concept'}).click();
 await expect(readerBody.locator('table')).toHaveCount(1);
 await expect(readerBody.locator('table thead th')).toHaveText(['Region','Outer limits','Inner limits']);
 await expect(readerBody.locator('table tbody tr')).toHaveCount(2);

 // 3. Focus Mode toggle hides outer chrome and expands reader height, then restores cleanly
 const sidebar=page.locator('aside[aria-label="Course navigation"]');
 await expect(sidebar).toBeVisible();
 await page.getByRole('button',{name:'Focus',exact:true}).click();
 await expect(sidebar).toBeHidden();
 await expect(page.locator('.global-header')).toBeHidden();
 await expect(page.getByRole('button',{name:'Exit focus',exact:true})).toBeVisible();
 const focusBox=(await readerBody.boundingBox())!;
 expect(focusBox.height).toBeGreaterThan(normalBox.height + 100);
 expect(focusBox.height).toBeGreaterThanOrEqual(600);

 await page.getByRole('button',{name:'Exit focus',exact:true}).click();
 await expect(sidebar).toBeVisible();
 await expect(page.locator('.global-header')).toBeVisible();

 // 4. First-class Section-Linked Original Quiz card inside Learn
 const quizSection=page.getByLabel('Section-linked graded problems');
 await expect(quizSection).toBeVisible();
 const quizCard=quizSection.locator('.linked-quiz-card').first();
 await expect(quizCard).toContainText('Original Graded Quiz');
 await expect(quizCard).toContainText('Independently verified');
 await expect(quizCard).toContainText('Quiz 1 Q1');
 await expect(quizCard).toContainText('Verify grid tick mark spacing on screenshot');

 // Inline screenshot image renders cleanly
 const quizImg=quizCard.locator('.linked-quiz-figure img');
 await expect(quizImg).toBeVisible();
 await expect(quizImg).toHaveAttribute('src',/\/api\/sources\/\d+\/file/);

 // Worked solution is collapsed by default, then expands on click
 const solutionDetails=quizCard.locator('details.linked-quiz-solution');
 await expect(solutionDetails).not.toHaveAttribute('open','');
 await solutionDetails.locator('summary').click();
 await expect(solutionDetails).toHaveAttribute('open','');
 await expect(solutionDetails).toContainText('The integral evaluates to');

 // Ask Tutor scopes right-hand tutor to this exact original Quiz problem
 await quizCard.getByRole('button',{name:/Ask Tutor/}).click();
 await expect(page.locator('.tutor-context strong')).toContainText('Quiz 1 Q1');

 // Practice in Dojo launches Dojo workspace
 await quizCard.getByRole('button',{name:'Practice in Dojo →',exact:true}).click();
 await expect(page.locator('.dojo-pane')).toBeVisible();
});

test('Dojo 1-4 quick-select rubric scale, P0 calibration, revisit mapping, and tier pill tooltips',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Rubric Scale Dojo'}})).json()).id;
 const mod=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 3: Integration'}})).json()).id;
 const sec=(await (await request.post('/api/modules/'+mod+'/sections',{data:{name:'Improper Integrals'}})).json()).id;
 await request.put('/api/sections/'+sec,{data:{guide:'# Improper Integrals\n\nCheck convergence limits carefully.'}});
 const d1=(await (await request.post('/api/modules/'+mod+'/drills',{
  data:{
   label:'Drill 1: Partial Credit',
   group_name:'Improper Integrals',
   statement:'Determine whether $\\int_1^\\infty x^{-p}\\,dx$ converges for $p=1$.',
   solution:'Diverges since $\\ln(b) \\to \\infty$.',
   drill_tier:'recall',
   scaffolding:'stripped',
  }
 })).json());
 const d2=(await (await request.post('/api/modules/'+mod+'/drills',{
  data:{
   label:'Drill 2: Flawless Pass',
   group_name:'Improper Integrals',
   statement:'Evaluate $\\int_0^\\infty e^{-2x}\\,dx$.',
   solution:'$1/2$.',
   drill_tier:'apply',
   scaffolding:'stripped',
  }
 })).json());

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();

 const expectedTooltips:Record<string,string>={
  recall:'Definitions, theorem hypotheses/conditions, and intuition',
  apply:'Standard problem-solving using the right method',
  derive:'Cold-start setup or first-principles derivation without scaffolds',
  debug:'Spot and fix subtle errors in a flawed proof or solution',
 };

 // 1. Verify tier pill tooltips in Today Customize drawer
 const customize=page.locator('details.dojo-customize');
 await customize.locator('summary').click();
 for(const [tier,tip] of Object.entries(expectedTooltips)){
  const pill=customize.getByRole('button',{name:`${tier}: ${tip}`,exact:true});
  await expect(pill).toBeVisible();
  await expect(pill).toHaveAttribute('title',tip);
 }

 // 2. Switch to By Module -> verify tier pill tooltips in single-module Setup view
 await page.getByRole('tab',{name:/By Module/}).click();
 await page.getByRole('button',{name:'Practice →',exact:true}).click();
 const setupFilters=page.locator('.sparring-filters');
 for(const [tier,tip] of Object.entries(expectedTooltips)){
  const pill=setupFilters.getByRole('button',{name:`${tier}: ${tip}`,exact:true});
  await expect(pill).toBeVisible();
  await expect(pill).toHaveAttribute('title',tip);
 }

 // 3. Start 2-question sparring session and verify 1-4 quick-select rubric scale
 await page.getByRole('button',{name:/Start 2-question review/}).click();
 const rubricGroup=page.getByRole('group',{name:'Rubric score (1–4)'});
 await expect(rubricGroup).toBeVisible();
 await expect(page.locator('.sparring-reflection input[type="number"]')).toHaveCount(0);

 // Verify toggle select + deselect behavior on Rubric 2 (Partial)
 const partialBtn=rubricGroup.getByRole('button',{name:'Rubric 2 (Partial)',exact:true});
 await expect(partialBtn).toHaveAttribute('aria-pressed','false');
 await partialBtn.click();
 await expect(partialBtn).toHaveAttribute('aria-pressed','true');
 await partialBtn.click();
 await expect(partialBtn).toHaveAttribute('aria-pressed','false');
 await partialBtn.click();
 await expect(partialBtn).toHaveAttribute('aria-pressed','true');

 // Q1: Confidence 5 + Rubric 2 (Partial -> 65) + Assisted -> P0 high_confidence_miss
 await page.getByRole('button',{name:'Confidence 5 (Mastery)'}).click();
 await page.getByLabel('Mistake note').fill('Forgot logarithmic divergence at p=1');
 await page.getByRole('button',{name:'Assisted',exact:true}).click();
 await expect(page.locator('.calibration-toast')).toContainText('P0 High-Confidence Miss');

 // Q2: Confidence 4 + Rubric 4 (Flawless -> 100) + Independent -> Calibrated Mastery
 await expect(page.getByText('Question 2 of 2',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Confidence 4 (Confident)'}).click();
 const flawlessBtn=rubricGroup.getByRole('button',{name:'Rubric 4 (Flawless)',exact:true});
 await flawlessBtn.click();
 await expect(flawlessBtn).toHaveAttribute('aria-pressed','true');
 await page.getByRole('button',{name:'Independent',exact:true}).click();

 // 4. Revisit questions before finishing -> verify 1-4 buttons & header pills reflect saved scores
 await page.getByRole('button',{name:'← Revisit questions'}).click();
 await expect(page.getByText('Question 2 of 2',{exact:true})).toBeVisible();
 await expect(rubricGroup.getByRole('button',{name:'Rubric 4 (Flawless)',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(page.locator('.question-card .question-meta').getByText('Rubric 4/4 (Flawless)',{exact:true})).toBeVisible();

 await page.getByRole('button',{name:'← Previous'}).click();
 await expect(page.getByText('Question 1 of 2',{exact:true})).toBeVisible();
 await expect(rubricGroup.getByRole('button',{name:'Rubric 2 (Partial)',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(page.locator('.question-card .question-meta').getByText('Rubric 2/4 (Partial)',{exact:true})).toBeVisible();

 // 5. Finish session and verify summary table + completed revisit display 1-4 scale
 await page.getByRole('button',{name:'Continue to assessment →'}).click();
 await page.getByRole('button',{name:'Save assessment & finish →'}).click();
 await expect(page.getByText('P0 High-Confidence Miss: 1',{exact:true})).toBeVisible();
 await expect(page.getByText('Calibrated Mastery: 1',{exact:true})).toBeVisible();
 const fsrsTable=page.locator('.fsrs-schedule-summary table');
 await expect(fsrsTable).toContainText('2/4 (Partial)');
 await expect(fsrsTable).toContainText('4/4 (Flawless)');

 // Revisit finished session and confirm 1-4 badge is displayed on question card
 await page.getByRole('button',{name:'Revisit this session'}).click();
 await expect(page.locator('.question-card .question-meta')).toContainText(/Rubric (2\/4 \(Partial\)|4\/4 \(Flawless\))/);

 // 6. Verify backend persisted exact 0-100 scores (65 and 100) for backward compatibility
 const modData=await (await request.get('/api/modules/'+mod)).json();
 const latestSid=modData.sessions[0].id;
 const sessData=await (await request.get('/api/sessions/'+latestSid)).json();
 const scores=sessData.items.map((it:any)=>it.rubric_score).sort((a:number,b:number)=>a-b);
 expect(scores).toEqual([65,100]);

 // 7. Verify legacy 0-100 stored rubric scores (e.g. 40 -> 1 Missed, 88 -> 3 Solid) map cleanly to 1-4 when revisiting
 const legacySid=(await (await request.post('/api/modules/'+mod+'/sessions',{data:{quota:2,mode:'cold_start_sparring'}})).json()).id;
 await request.put(`/api/sessions/${legacySid}/items/${d1.id}`,{data:{result:'Incorrect',confidence_pre:2,rubric_score:40}});
 await request.put(`/api/sessions/${legacySid}/items/${d2.id}`,{data:{result:'Independent',confidence_pre:4,rubric_score:88}});
 await page.reload();
 await page.getByRole('button',{name:'Resume Active Session →'}).click();
 await page.getByRole('button',{name:'← Revisit questions'}).click();
 const revisitCard=page.locator('.dojo-player .question-card');
 const revisitRubricGroup=page.getByRole('group',{name:'Rubric score (1–4)'});
 const checkMappedItem=async()=>{
  const metaText=await revisitCard.locator('.question-meta').innerText();
  if(metaText.includes('Rubric 1/4 (Missed)')){
   await expect(revisitRubricGroup.getByRole('button',{name:'Rubric 1 (Missed)',exact:true})).toHaveAttribute('aria-pressed','true');
   return 'missed';
  }
  await expect(revisitCard.locator('.question-meta').getByText('Rubric 3/4 (Solid)',{exact:true})).toBeVisible();
  await expect(revisitRubricGroup.getByRole('button',{name:'Rubric 3 (Solid)',exact:true})).toHaveAttribute('aria-pressed','true');
  return 'solid';
 };
 const firstMapped=await checkMappedItem();
 await page.getByRole('button',{name:'Next →'}).click();
 const secondMapped=await checkMappedItem();
 expect([firstMapped,secondMapped].sort()).toEqual(['missed','solid']);
});

test('sidebar drag-and-drop and keyboard module reordering persists across reload, Dojo, and Command Center',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Reorder Course'}})).json()).id;
 await request.post('/api/courses/'+course+'/modules',{data:{name:'Module A: Foundations'}});
 await request.post('/api/courses/'+course+'/modules',{data:{name:'Module B: Methods'}});
 await request.post('/api/courses/'+course+'/modules',{data:{name:'Module C: Synthesis'}});

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));

 const sidebarNames=async()=>{
  const texts=await page.locator('aside .module-node .nav-module-label > span:first-child').allInnerTexts();
  return texts.map((t)=>t.trim());
 };

 await expect.poll(sidebarNames).toEqual([
  'Module A: Foundations',
  'Module B: Methods',
  'Module C: Synthesis',
 ]);

 // Drag Module C onto Module A -> Module C moves before Module A
 const handleC=page.getByLabel('Drag to reorder Module C: Synthesis');
 const nodeA=page.locator('aside .module-node',{hasText:'Module A: Foundations'});
 const reorderResp1=page.waitForResponse(
  (r)=>r.url().includes(`/api/courses/${course}/modules/reorder`) && r.request().method()==='PUT' && r.status()===200,
 );
 await handleC.dragTo(nodeA);
 await reorderResp1;

 await expect.poll(sidebarNames).toEqual([
  'Module C: Synthesis',
  'Module A: Foundations',
  'Module B: Methods',
 ]);

 // Verify full page reload preserves the reordered sidebar list
 await page.reload();
 await expect.poll(sidebarNames).toEqual([
  'Module C: Synthesis',
  'Module A: Foundations',
  'Module B: Methods',
 ]);

 // Verify Practice Dojo By Module tab reflects the persisted order
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();
 await page.getByRole('tab',{name:/By Module/}).click();
 const dojoRowNames=async()=>{
  const texts=await page.locator('.dojo-module-row .dojo-module-title, .dojo-module-row strong').allInnerTexts();
  return texts.filter((t)=>t.startsWith('Module ')).map((t)=>t.trim());
 };
 await expect.poll(dojoRowNames).toEqual([
  'Module C: Synthesis',
  'Module A: Foundations',
  'Module B: Methods',
 ]);

 // Verify Command Center pipeline reflects the persisted order
 await page.getByRole('button',{name:'Today',exact:true}).click();
 await page.getByRole('tab',{name:'Study Plan',exact:true}).click();
 const ccCards=page.locator('.cc-pipeline-card',{hasText:'Reorder Course'});
 await expect(ccCards).toHaveCount(3);
 const ccOrder=await ccCards.locator('h3').allInnerTexts();
 expect(ccOrder.map((t)=>t.split('·')[0].trim())).toEqual([
  'Module C: Synthesis',
  'Module A: Foundations',
  'Module B: Methods',
 ]);

 // Return to Courses and verify Alt+ArrowDown keyboard reorder on Module C -> moves to index 1
 await openStudioView(page,'Learn','Courses');
 await page.getByRole('button',{name:/Coursework/}).click();
 const handleCAgain=page.getByLabel('Drag to reorder Module C: Synthesis');
 await handleCAgain.focus();
 const reorderResp2=page.waitForResponse(
  (r)=>r.url().includes(`/api/courses/${course}/modules/reorder`) && r.request().method()==='PUT' && r.status()===200,
 );
 await page.keyboard.press('Alt+ArrowDown');
 await reorderResp2;

 await expect.poll(sidebarNames).toEqual([
  'Module A: Foundations',
  'Module C: Synthesis',
  'Module B: Methods',
 ]);

 // Verify normal click-to-select still works and order persists across another reload
 await page.locator('aside .module-node',{hasText:'Module C: Synthesis'}).getByRole('button',{name:/Module C: Synthesis/}).click();
 await expect(page.locator('.coursework-pane main header h1')).toHaveText('Module C: Synthesis');
 await page.reload();
 await expect.poll(sidebarNames).toEqual([
  'Module A: Foundations',
  'Module C: Synthesis',
  'Module B: Methods',
 ]);
});

test('Math-first Math | Why guides, Worked Problems (structured + legacy), and Reformat preview/apply flow',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Math-First Course'}})).json()).id;
 const mod=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 15 — Multiple Integrals'}})).json()).id;

 const guideWithMathWhy=[
  '# 15.1 Double Integrals',
  '',
  '### Calculation Template',
  '',
  '| Math | Why |',
  '| --- | --- |',
  '| $\\int_0^2 \\int_0^1 (2x + y)\\,dx\\,dy$ | Set up iterated integral over $[0,1]\\times[0,2]$ |',
  '| $\\int_0^1 (2x + y)\\,dx = 1 + y$ | Integrate inner variable $x$ holding $y$ fixed |',
  '| $\\int_0^2 (1 + y)\\,dy = 4$ | Integrate outer variable $y$ from $0$ to $2$ |',
  '',
  '**SOURCE / CONTEXT**',
  'Redundant legacy inline quiz dump text that should auto-collapse.',
 ].join('\n');

 const sec=(await (await request.post('/api/modules/'+mod+'/sections',{data:{name:'15.1 Double Integrals'}})).json()).id;
 await request.put('/api/sections/'+sec,{data:{guide:guideWithMathWhy}});

 // 1. Structured solution_steps question
 const structuredQ=(await (await request.post('/api/modules/'+mod+'/questions',{
  data:{
   source:'Homework',
   label:'HW 15 Q1',
   group_name:'Double Integrals',
   section_id:sec,
   statement:'Evaluate $\\iint_R (2x + y)\\,dA$ over $R = [0,1]\\times[0,2]$.',
   solution:'',
   solution_steps:[
    {math:'$\\int_0^1 (2x + y)\\,dx = [x^2 + xy]_0^1 = 1 + y$',why:'Integrate inner variable $x$ first'},
    {math:'$\\int_0^2 (1 + y)\\,dy = [y + y^2/2]_0^2 = 4$',why:'Evaluate outer integral in $y$'},
   ],
   answer_summary:'$4$',
   common_trap:'Swapping $dx\\,dy$ without swapping the rectangular bounds.',
  },
 })).json()).id;

 // 2. Legacy 8-stage prose-heavy question (already-imported style)
 const legacyQ=(await (await request.post('/api/modules/'+mod+'/questions',{
  data:{
   source:'Quiz',
   label:'Quiz 15 Q2',
   group_name:'Double Integrals',
   section_id:sec,
   statement:'Compute $\\int_0^1 \\int_0^3 6xy^2\\,dy\\,dx$.',
   solution:[
    '**SOURCE / CONTEXT**',
    'Module 15 Quiz 1 Q2',
    '',
    '**GIVEN / FIND**',
    'Rectangular region $0\\le x\\le 1$, $0\\le y\\le 3$.',
    '',
    '**METHOD SELECTION**',
    'Apply Fubini Theorem on constant bounds.',
    '',
    '**SOLUTION**',
    '1. $\\int_0^3 6xy^2\\,dy = [2xy^3]_0^3 = 54x$ — Hold $x$ constant and integrate $y^2$',
    '2. $\\int_0^1 54x\\,dx = [27x^2]_0^1 = 27$ — Evaluate outer integral in $x$',
    '',
    '**ANSWER**',
    '$27$',
    '',
    '**VERIFICATION**',
    'Separable product $(\\int_0^1 6x\\,dx)(\\int_0^3 y^2\\,dy) = 3 \\cdot 9 = 27$.',
    '',
    '**COMMON TRAP**',
    'Treating $x$ as a variable during the inner $dy$ integration.',
   ].join('\n'),
  },
 })).json()).id;

 // Mock only preview (apply=false) calls for Reformat to Math | Why; let apply=true hit the real backend!
 await page.route('**/api/sections/*/reformat-math-first',async(route)=>{
  const payload=route.request().postDataJSON();
  if(payload && payload.apply===false){
   await route.fulfill({
    status:200,
    contentType:'application/json',
    body:JSON.stringify({
     section_id:sec,
     before_guide:guideWithMathWhy,
     after_guide:[
      '# 15.1 Double Integrals (Upgraded)',
      '',
      '| Math | Why |',
      '| --- | --- |',
      '| $\\iint_R f(x,y)\\,dA = \\int_c^d \\int_a^b f(x,y)\\,dx\\,dy$ | Apply Fubini Theorem on rectangle |',
      '| $\\int_0^2 (1 + y)\\,dy = 4$ | Integrate outer variable after inner evaluation |',
     ].join('\n'),
     applied:false,
     revision_id:null,
     model:'gpt-mock-deep',
     usage:{input_tokens:100,output_tokens:80},
    }),
   });
   return;
  }
  await route.continue();
 });

 await page.route('**/api/questions/*/reformat-math-first',async(route)=>{
  const payload=route.request().postDataJSON();
  if(payload && payload.apply===false){
   await route.fulfill({
    status:200,
    contentType:'application/json',
    body:JSON.stringify({
     question_id:legacyQ,
     before_solution:'Legacy solution',
     after_solution:'| Math | Why |\n| --- | --- |\n| $54x$ | Inner integral |\n| $27$ | Outer integral |\n\n**Answer:** $27$',
     before_solution_steps:[],
     after_solution_steps:[
      {math:'$\\int_0^3 6xy^2\\,dy = 54x$',why:'AI-reformatted inner $y$ integration'},
      {math:'$\\int_0^1 54x\\,dx = 27$',why:'AI-reformatted outer $x$ integration'},
     ],
     answer_summary:'$27$',
     common_trap:'Watch the inner integration variable.',
     applied:false,
     model:'gpt-mock-deep',
     usage:{input_tokens:90,output_tokens:70},
    }),
   });
   return;
  }
  await route.continue();
 });

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 15 — Multiple Integrals'}).first().click();

 // 1. Verify | Math | Why | table in Learn gets dedicated .math-why-table styling & SOURCE / CONTEXT auto-collapses
 const readerBody=page.getByLabel('Reading content');
 await expect(readerBody.locator('.math-why-wrap table.math-why-table')).toBeVisible();
 await expect(readerBody.locator('table.math-why-table thead')).toContainText('Math');
 await expect(readerBody.locator('table.math-why-table thead')).toContainText('Why');
 await expect(readerBody.locator('table.math-why-table tbody tr')).toHaveCount(3);

 const collapsedDump=readerBody.locator('details.guide-source-dump');
 await expect(collapsedDump).toBeVisible();
 await expect(collapsedDump).not.toHaveAttribute('open','');

 // Verify linked legacy Quiz card in Learn immediately renders math-first WorkedSolutionView
 const quizSection=page.getByLabel('Section-linked graded problems');
 const legacyLinkedCard=quizSection.locator('.linked-quiz-card',{hasText:'Quiz 15 Q2'});
 await expect(legacyLinkedCard).toBeVisible();
 const linkedDetails=legacyLinkedCard.locator('details.linked-quiz-solution');
 await linkedDetails.locator('summary').click();
 await expect(linkedDetails.locator('table.math-why-table tbody tr')).toHaveCount(2);
 await expect(linkedDetails.locator('.worked-answer-box')).toContainText('27');
 await expect(linkedDetails.locator('.exam-trap-line')).toContainText('inner');
 const linkedSetup=linkedDetails.locator('details.worked-setup-notes');
 await expect(linkedSetup).toBeVisible();
 await expect(linkedSetup).not.toHaveAttribute('open','');

 // 2. Verify Reformat to Math | Why preview & apply on Learn section saves a guide_revision!
 await page.getByRole('button',{name:/Reformat to Math \| Why/}).first().click();
 const guidePreviewCard=page.getByLabel('Guide Math | Why reformat preview');
 await expect(guidePreviewCard).toBeVisible();
 await expect(guidePreviewCard.getByLabel('Section guide Math | Why diff preview')).toContainText('15.1 Double Integrals (Upgraded)');
 await guidePreviewCard.getByRole('button',{name:'Rendered Math | Why',exact:true}).click();
 await expect(guidePreviewCard.locator('table.math-why-table')).toBeVisible();
 await guidePreviewCard.getByRole('button',{name:'Apply & save revision',exact:true}).click();
 await expect(page.locator('.reformat-notice')).toContainText('Applied Math | Why reformat');
 await expect(readerBody).toContainText('15.1 Double Integrals (Upgraded)');
 const revisions=await (await request.get('/api/sections/'+sec+'/revisions')).json();
 expect(revisions.length).toBeGreaterThanOrEqual(2);
 expect(revisions[0].guide).toContain('Calculation Template');

 // 3. Verify Review -> Worked Problems renders BOTH structured & legacy solutions + Raw Markdown toggle + Reformat flow
 const stageNav=page.locator('main > nav');
 await stageNav.getByRole('button',{name:'Review',exact:true}).click();
 await page.getByRole('tab',{name:'Worked Problems',exact:true}).click();
 const workedSheet=page.getByLabel('Worked Problems Math-First View');
 await expect(workedSheet).toBeVisible();

 // Structured card (HW 15 Q1)
 const structuredCard=workedSheet.locator('.worked-card',{hasText:'HW 15 Q1'});
 await expect(structuredCard.locator('table.math-why-table tbody tr')).toHaveCount(2);
 await expect(structuredCard.locator('.worked-answer-box')).toContainText('4');
 await expect(structuredCard.locator('.exam-trap-line')).toContainText('Swapping');

 // Legacy 8-stage card (Quiz 15 Q2) upgraded automatically with Setup & notes collapsed
 const legacyCard=workedSheet.locator('.worked-card',{hasText:'Quiz 15 Q2'});
 await expect(legacyCard.locator('table.math-why-table tbody tr')).toHaveCount(2);
 await expect(legacyCard.locator('.worked-answer-box')).toContainText('27');
 const setupNotes=legacyCard.locator('details.worked-setup-notes');
 await expect(setupNotes).toBeVisible();
 await expect(setupNotes).not.toHaveAttribute('open','');
 await setupNotes.locator('summary').click();
 await expect(setupNotes).toHaveAttribute('open','');
 await expect(setupNotes).toContainText('Fubini');

 // Raw Markdown toggle works and emits crisp | Math | Why | table
 await workedSheet.getByRole('button',{name:'Raw Markdown',exact:true}).click();
 const rawPreview=workedSheet.getByLabel('Export document preview');
 await expect(rawPreview).toContainText('| Math | Why |');
 await expect(rawPreview).toContainText('**Answer:** $4$');
 await expect(rawPreview).not.toContainText('**METHOD SELECTION**');
 await workedSheet.getByRole('button',{name:'Math-First',exact:true}).click();

 // Reformat to Math | Why preview & apply on Quiz 15 Q2 persists structured solution_steps
 await legacyCard.getByRole('button',{name:/Reformat to Math \| Why/}).click();
 const qPreviewCard=legacyCard.locator('.reformat-preview-card');
 await expect(qPreviewCard).toBeVisible();
 await expect(qPreviewCard).toContainText('AI-reformatted inner');
 await qPreviewCard.getByRole('button',{name:'Apply Math | Why',exact:true}).click();
 await expect(legacyCard).toContainText('AI-reformatted inner');

 const updatedSol=await (await request.get(`/api/modules/${mod}/questions/${legacyQ}/solution`)).json();
 expect(updatedSol.solution_steps).toHaveLength(2);
 expect(updatedSol.solution_steps[0].why).toContain('AI-reformatted inner');
 expect(structuredQ).toBeGreaterThan(0);
});

test('Progressive Math | Why step-by-step reveal works across Learn, Worked Problems, and Dojo',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Progressive Reveal Course'}})).json()).id;
 const mod=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 8 — Power Series'}})).json()).id;
 const sec=(await (await request.post('/api/modules/'+mod+'/sections',{data:{name:'8.1 Ratio Test'}})).json()).id;
 await request.put('/api/sections/'+sec,{data:{guide:'# 8.1 Ratio Test\n\nDetermine radius of convergence with the ratio test.'}});

 await request.post('/api/modules/'+mod+'/questions',{
  data:{
   source:'Homework',
   label:'HW 8 Q1',
   group_name:'Ratio Test',
   section_id:sec,
   statement:'Find the radius of convergence of $\\sum_{n=1}^{\\infty} \\frac{x^n}{n \\cdot 3^n}$.',
   solution:'',
   solution_steps:[
    {math:'$\\left|\\frac{a_{n+1}}{a_n}\\right| = \\frac{n}{n+1}\\frac{|x|}{3}$',why:'Form the consecutive term ratio'},
    {math:'$\\lim_{n\\to\\infty} \\frac{n}{n+1}\\frac{|x|}{3} = \\frac{|x|}{3}$',why:'Take the limit as $n \\to \\infty$'},
    {math:'$\\frac{|x|}{3} < 1 \\implies |x| < 3$',why:'Require ratio $< 1$ for absolute convergence'},
   ],
   answer_summary:'$R = 3$',
   common_trap:'Forgetting to check endpoints separately when asked for the interval.',
  },
 });

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 8 — Power Series'}).first().click();

 // 1. Learn -> Linked Original HW card starts in progressive mode
 const quizSection=page.getByLabel('Section-linked graded problems');
 const linkedCard=quizSection.locator('.linked-quiz-card',{hasText:'HW 8 Q1'});
 const linkedDetails=linkedCard.locator('details.linked-quiz-solution');
 await linkedDetails.locator('summary').click();

 const learnSteps=linkedDetails.locator('.progressive-math-steps');
 await expect(learnSteps).toHaveAttribute('data-progressive-active','true');
 await expect(learnSteps).toHaveAttribute('data-revealed-count','0');
 await expect(learnSteps.getByRole('button',{name:'Reveal next step (0 / 3)'})).toBeVisible();
 await expect(linkedDetails.locator('.worked-answer-box')).toHaveAttribute('data-masked','true');
 await expect(learnSteps.locator('td[data-col="math"][data-step-index="0"]')).toHaveAttribute('data-cell-state','masked');
 await expect(learnSteps.locator('td[data-col="why"][data-step-index="0"]')).toHaveAttribute('data-cell-state','masked');

 // Peek "Why" hints reveals ONLY the right-hand Why column while left Math stays masked (aria-hidden)
 const peekBtn=learnSteps.getByRole('button',{name:'Peek "Why" hints'});
 await peekBtn.click();
 await expect(peekBtn).toHaveAttribute('aria-pressed','true');
 await expect(learnSteps.locator('td[data-col="why"][data-step-index="0"]')).toHaveAttribute('data-cell-state','peeked');
 await expect(learnSteps.locator('td[data-col="why"][data-step-index="0"]')).toContainText('Form the consecutive term ratio');
 await expect(learnSteps.locator('td[data-col="why"][data-step-index="2"]')).toContainText('Require ratio');
 await expect(learnSteps.locator('td[data-col="math"][data-step-index="0"]')).toHaveAttribute('data-cell-state','masked');
 await expect(learnSteps.locator('td[data-col="math"][data-step-index="0"] .progressive-blurred')).toHaveAttribute('aria-hidden','true');
 await expect(learnSteps.locator('td[data-col="math"][data-step-index="0"] .progressive-mask-placeholder')).toContainText('Step 1 math hidden');

 // Reveal next step reveals row 0 fully while keeping rows 1 & 2 math masked
 await learnSteps.getByRole('button',{name:'Reveal next step (0 / 3)'}).click();
 await expect(learnSteps).toHaveAttribute('data-revealed-count','1');
 await expect(learnSteps.locator('td[data-col="math"][data-step-index="0"]')).toHaveAttribute('data-cell-state','revealed');
 await expect(learnSteps.locator('td[data-col="math"][data-step-index="1"]')).toHaveAttribute('data-cell-state','masked');
 await expect(learnSteps.getByRole('button',{name:'Reveal next step (1 / 3)'})).toBeVisible();

 // Show all reveals all steps and unmasks the final answer
 await learnSteps.getByRole('button',{name:'Show all'}).click();
 await expect(learnSteps).toHaveAttribute('data-revealed-count','3');
 await expect(learnSteps.locator('td[data-col="math"][data-step-index="2"]')).toHaveAttribute('data-cell-state','revealed');
 await expect(linkedDetails.locator('.worked-answer-box')).toHaveAttribute('data-masked','false');
 await expect(learnSteps.getByRole('button',{name:'Reveal next step (3 / 3)'})).toBeDisabled();

 // Reset masks all steps again
 await learnSteps.getByRole('button',{name:'Reset'}).click();
 await expect(learnSteps).toHaveAttribute('data-revealed-count','0');
 await expect(learnSteps.locator('td[data-col="math"][data-step-index="0"]')).toHaveAttribute('data-cell-state','masked');
 await expect(linkedDetails.locator('.worked-answer-box')).toHaveAttribute('data-masked','true');

 // 2. Review -> Worked Problems starts in reading mode with 1-click "Practice step-by-step" toggle
 const stageNav=page.locator('main > nav');
 await stageNav.getByRole('button',{name:'Review',exact:true}).click();
 await page.getByRole('tab',{name:'Worked Problems',exact:true}).click();
 const workedCard=page.getByLabel('Worked Problems Math-First View').locator('.worked-card',{hasText:'HW 8 Q1'});
 const workedSteps=workedCard.locator('.progressive-math-steps');
 await expect(workedSteps).toHaveAttribute('data-progressive-active','false');
 await expect(workedCard.locator('.worked-answer-box')).toHaveAttribute('data-masked','false');
 await workedSteps.getByRole('button',{name:'Practice step-by-step'}).click();
 await expect(workedSteps).toHaveAttribute('data-progressive-active','true');
 await expect(workedSteps).toHaveAttribute('data-revealed-count','0');
 await expect(workedSteps.locator('td[data-col="math"][data-step-index="0"]')).toHaveAttribute('data-cell-state','masked');
 await workedSteps.getByRole('button',{name:'Peek "Why" hints'}).click();
 await expect(workedSteps.locator('td[data-col="why"][data-step-index="1"]')).toHaveAttribute('data-cell-state','peeked');
 await expect(workedSteps.locator('td[data-col="math"][data-step-index="1"]')).toHaveAttribute('data-cell-state','masked');
 await workedSteps.getByRole('button',{name:'Show all'}).click();
 await expect(workedCard.locator('.worked-answer-box')).toHaveAttribute('data-masked','false');

 // 3. Dojo Check solution starts in progressive mode
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();
 await page.getByRole('tab',{name:/By Module/}).click();
 await page.locator('.dojo-module-row',{hasText:'Module 8 — Power Series'}).getByRole('button',{name:'Practice →'}).click();
 await page.getByRole('button',{name:/Start 1-question review/}).click();
 await page.getByRole('button',{name:'Check solution',exact:true}).click();
 const dojoSteps=page.locator('.dojo-player .solution-panel .progressive-math-steps');
 await expect(dojoSteps).toHaveAttribute('data-progressive-active','true');
 await expect(dojoSteps).toHaveAttribute('data-revealed-count','0');
 await dojoSteps.getByRole('button',{name:'Peek "Why" hints'}).click();
 await expect(dojoSteps.locator('td[data-col="why"][data-step-index="0"]')).toHaveAttribute('data-cell-state','peeked');
 await expect(dojoSteps.locator('td[data-col="math"][data-step-index="0"]')).toHaveAttribute('data-cell-state','masked');
 await dojoSteps.getByRole('button',{name:'Reveal next step (0 / 3)'}).click();
 await expect(dojoSteps.locator('td[data-col="math"][data-step-index="0"]')).toHaveAttribute('data-cell-state','revealed');
 await dojoSteps.getByRole('button',{name:'Show all'}).click();
 await expect(page.locator('.dojo-player .solution-panel .worked-answer-box')).toHaveAttribute('data-masked','false');
});

test('Implicit fractional prerequisite credit refreshes upstream prerequisites in Dojo and Concepts inspector',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Implicit DAG Course'}})).json()).id;
 const mod=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 16 — Laurent Series'}})).json()).id;

 const cModulus=(await (await request.post('/api/courses/'+course+'/concepts',{data:{title:'Complex Modulus',module_id:mod}})).json()).id;
 const cRatio=(await (await request.post('/api/courses/'+course+'/concepts',{data:{title:'Ratio Test',module_id:mod}})).json()).id;
 const cLaurent=(await (await request.post('/api/courses/'+course+'/concepts',{data:{title:'Laurent Series',module_id:mod}})).json()).id;

 await request.post('/api/courses/'+course+'/concept-edges',{data:{prerequisite_concept_id:cModulus,dependent_concept_id:cRatio}});
 await request.post('/api/courses/'+course+'/concept-edges',{data:{prerequisite_concept_id:cRatio,dependent_concept_id:cLaurent}});

 await request.post('/api/modules/'+mod+'/drills',{
  data:{
   label:'Laurent Drill 1',
   group_name:'Laurent Series',
   statement:'Find the Laurent series of $\\frac{1}{z(z-1)}$ on $0 < |z| < 1$.',
   solution:'Expand $-\\frac{1}{z}\\sum_{n=0}^{\\infty} z^n$.',
   concept_id:cLaurent,
  },
 });
 await request.post('/api/modules/'+mod+'/drills',{
  data:{
   label:'Laurent Drill 2',
   group_name:'Laurent Series',
   statement:'Classify the singularity at $z=0$ from the principal part.',
   solution:'Simple pole because $a_{-1} = -1$ and $a_{-k}=0$ for $k \\ge 2$.',
   concept_id:cLaurent,
  },
 });

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();
 await page.getByRole('tab',{name:/By Module/}).click();
 await page.locator('.dojo-module-row',{hasText:'Module 16 — Laurent Series'}).getByRole('button',{name:'Practice →'}).click();
 await page.getByRole('button',{name:/Start 2-question review/}).click();

 // Pass Question 1 (Laurent Series) -> in-session feedback banner shows both upstream prerequisites refreshed
 await page.getByRole('button',{name:'Confidence 4 (Confident)'}).click();
 await page.getByRole('button',{name:'Independent',exact:true}).click();
 const toastBanner=page.locator('.dojo-attempt-feedback .implicit-prereq-banner');
 await expect(toastBanner).toBeVisible();
 await expect(toastBanner).toContainText('Also refreshed 2 prerequisites:');
 await expect(toastBanner).toContainText('Ratio Test');
 await expect(toastBanner).toContainText('Complex Modulus');

 // Pass Question 2 and finish session -> completion summary displays aggregated prerequisite refresh banner
 await page.getByRole('button',{name:'Confidence 4 (Confident)'}).click();
 await page.getByRole('button',{name:'Independent',exact:true}).click();
 await page.getByRole('button',{name:'Save assessment & finish'}).click();
 const summaryBanner=page.locator('.implicit-prereq-summary .implicit-prereq-banner');
 await expect(summaryBanner).toBeVisible();
 await expect(summaryBanner).toContainText('Also refreshed 2 prerequisites:');
 await expect(summaryBanner).toContainText('Ratio Test');
 await expect(summaryBanner).toContainText('Complex Modulus');

 // Check Concepts tab expanded inspector shows implicit refresh note
 await page.getByRole('button',{name:'Exit to Dojo overview'}).click();
 await page.getByRole('tab',{name:/Concepts/}).click();
 const ratioRow=page.locator('.concept-item',{hasText:'Ratio Test'});
 await ratioRow.getByRole('button',{name:/Details/}).click();
 await expect(ratioRow.locator('.concept-implicit-note')).toContainText('Implicitly refreshed via downstream mastery');
});

test('Cmd+K global search jumps to formula, section, and concept, and keyboard-first Dojo runs hands-free',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Search & Keyboard Course'}})).json()).id;
 const mod=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 18 — Green Identities'}})).json()).id;

 const manifest={
  schema_version:2,
  course:'Search & Keyboard Course',
  module:{
   name:'Module 18 — Green Identities',
   overview_markdown:'Green identities overview.',
   learning_objectives:['Apply Green First Identity for uniqueness'],
  },
  sections:[
   {
    name:'18.1 Green First Identity',
    guide_markdown:'# 18.1 Green First Identity\n\nApply the divergence theorem to scalar potential fields $u \\nabla v$ for energy estimates.',
   },
  ],
  concepts:[
   {
    slug:'harmonic-uniqueness-green',
    title:'Harmonic Uniqueness Principle',
    description:'Dirichlet boundary values uniquely determine harmonic functions via Green energy integral.',
    guide_section:'18.1 Green First Identity',
   },
  ],
  original_questions:[
   {
    stable_id:'M18-HW1',
    source:'Homework',
    label:'HW 18 Q1',
    group_name:'Green Identity',
    concept:'harmonic-uniqueness-green',
    section:'18.1 Green First Identity',
    statement:'Prove that a harmonic function vanishing on $\\partial \\Omega$ is identically zero.',
    solution:'Apply Green First Identity with $v=u$ so $\\int_\\Omega |\\nabla u|^2\\,dV = 0$, hence $u \\equiv 0$.',
    solution_steps:[
     {math:'$\\int_\\Omega |\\nabla u|^2\\,dV = \\int_{\\partial\\Omega} u \\frac{\\partial u}{\\partial n}\\,dS = 0$',why:'Apply Green First Identity with $v = u$'},
     {math:'$\\nabla u \\equiv 0 \\implies u \\equiv 0$',why:'Zero gradient plus zero boundary value forces $u=0$'},
    ],
    answer_summary:'$u \\equiv 0$ on $\\Omega$',
   },
   {
    stable_id:'M18-HW2',
    source:'Homework',
    label:'HW 18 Q2',
    group_name:'Green Identity',
    concept:'harmonic-uniqueness-green',
    section:'18.1 Green First Identity',
    statement:'Verify the symmetry of the Dirichlet Laplacian using Green Second Identity.',
    solution:'Both boundary integrals vanish when $u=v=0$ on $\\partial\\Omega$.',
   },
  ],
  exam_reference:[
   {
    problem_type:'Green First Energy Identity',
    concept:'harmonic-uniqueness-green',
    cue:'Integral of squared gradient on bounded domain',
    key_formula:'$$\\int_\\Omega (u \\Delta v + \\nabla u \\cdot \\nabla v)\\,dV = \\int_{\\partial\\Omega} u \\frac{\\partial v}{\\partial n}\\,dS$$',
    conditions:'$u \\in C^1(\\bar\\Omega)$, $v \\in C^2(\\bar\\Omega)$',
    annotated_steps:[
     {math:'$\\operatorname{div}(u \\nabla v) = u \\Delta v + \\nabla u \\cdot \\nabla v$',why:'Product rule for divergence'},
    ],
    common_trap_check:'Forgetting the outward unit normal sign on the boundary term.',
   },
  ],
 };

 const prevRes=await request.post(`/api/modules/${mod}/bundle/preview`,{
  multipart:{manifest_json:JSON.stringify(manifest)},
 });
 expect(prevRes.status(),await prevRes.text()).toBe(200);
 const previewId=(await prevRes.json()).preview_id;
 const impRes=await request.post(`/api/modules/${mod}/bundle/import`,{
  data:{preview_id:previewId,merge_policy:'safe_merge'},
 });
 expect(impRes.status()).toBe(200);

 // 1. Open Cmd+K palette via global header button, check quick jumps, then jump to Exam Reference formula
 await page.goto('/');
 await page.getByRole('button',{name:'Search (⌘K)'}).click();
 const dialog=page.getByRole('dialog',{name:'Global search'});
 await expect(dialog).toBeVisible();
 await expect(dialog.getByRole('option',{name:/Today's Study Plan/})).toBeVisible();
 await expect(dialog.getByRole('option',{name:/Practice Dojo/})).toBeVisible();

 const searchInput=dialog.getByRole('searchbox');
 await searchInput.fill('Green First Energy Identity');
 const formulaOpt=dialog.locator('.command-palette-item[data-result-kind="exam_ref"]').first();
 await expect(formulaOpt).toBeVisible();
 await expect(formulaOpt).toContainText('Formula');
 await searchInput.press('Enter');

 // Should land in Review -> Exam Reference with that card highlighted
 await expect(dialog).toHaveCount(0);
 const highlightedCard=page.locator('.exam-card.is-highlighted');
 await expect(highlightedCard).toBeVisible();
 await expect(highlightedCard).toContainText('Green First Energy Identity');

 // 2. Open palette with Control+k and jump to a Guide section
 await page.keyboard.press('Control+k');
 await expect(dialog).toBeVisible();
 await searchInput.fill('energy estimates');
 const sectionOpt=dialog.locator('.command-palette-item[data-result-kind="section"]').first();
 await expect(sectionOpt).toBeVisible();
 await sectionOpt.click();
 await expect(page.getByLabel('Reading content')).toContainText('Apply the divergence theorem');

 // 3. Open palette with Control+k and jump to a Concept -> Dojo Concepts expanded & highlighted
 await page.keyboard.press('Control+k');
 await expect(dialog).toBeVisible();
 await searchInput.fill('Harmonic Uniqueness Principle');
 const conceptOpt=dialog.locator('.command-palette-item[data-result-kind="concept"]').first();
 await expect(conceptOpt).toBeVisible();
 await conceptOpt.click();
 const conceptCard=page.locator('.concept-item',{hasText:'Harmonic Uniqueness Principle'});
 await expect(conceptCard).toBeVisible();
 await expect(conceptCard).toHaveClass(/is-expanded/);
 await expect(conceptCard).toHaveClass(/is-highlighted/);

 // 4. Keyboard-first Dojo session (4 confidence -> Space reveal -> h peek -> Space step -> Shift+Space all -> 3 rubric -> i Independent -> ? shortcuts -> Enter next)
 await page.getByRole('tab',{name:/By Module/}).click();
 await page.locator('.dojo-module-row',{hasText:'Module 18 — Green Identities'}).getByRole('button',{name:'Practice →'}).click();
 await page.getByRole('button',{name:/Start 2-question review/}).click();
 await expect(page.getByText('Question 1 of 2',{exact:true})).toBeVisible();

 // Ensure body has focus (not an input)
 await page.locator('.dojo-player').click();

 // The player renders before session setup releases the keyboard controls.
 await expect(page.getByRole('button',{name:'Confidence 4 (Confident)'})).toBeEnabled();
 await page.keyboard.press('4');
 await expect(page.getByRole('button',{name:'Confidence 4 (Confident)'})).toHaveAttribute('aria-pressed','true');

 // Space reveals solution
 await page.keyboard.press('Space');
 const solPanel=page.locator('.dojo-player .solution-panel');
 await expect(solPanel).toBeVisible();

 // If Q1 has progressive steps, test h (Peek Why), Space (next step), Shift+Space (show all)
 const progSteps=solPanel.locator('.progressive-math-steps');
 if((await progSteps.count())>0){
  await expect(progSteps).toHaveAttribute('data-revealed-count','0');
  await page.keyboard.press('h');
  await expect(progSteps).toHaveAttribute('data-peek-why','true');
  await page.keyboard.press('Space');
  await expect(progSteps).toHaveAttribute('data-revealed-count','1');
  await page.keyboard.press('Shift+Space');
  await expect(progSteps).toHaveAttribute('data-revealed-count','2');
 }

 // 3 toggles rubric 3 (Solid)
 await page.keyboard.press('3');
 await expect(page.getByRole('button',{name:'Rubric 3 (Solid)'})).toHaveAttribute('aria-pressed','true');

 // i selects Independent without skipping ahead before Enter
 await page.keyboard.press('i');
 await expect(page.getByRole('button',{name:'Independent',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(page.getByText('Question 1 of 2',{exact:true})).toBeVisible();

 // ? toggles compact shortcut cheat strip inside player footer
 await page.keyboard.press('?');
 const shortcutStrip=page.getByRole('region',{name:'Dojo keyboard shortcuts'});
 await expect(shortcutStrip).toBeVisible();
 await page.keyboard.press('?');
 await expect(shortcutStrip).toHaveCount(0);

 // Enter advances to Question 2 of 2
 await page.keyboard.press('Enter');
 await expect(page.getByText('Question 2 of 2',{exact:true})).toBeVisible();

 // Finish Question 2 with keyboard: Space reveal -> i Independent -> Enter to Assessment
 await page.keyboard.press('Space');
 await expect(page.locator('.dojo-player .solution-panel')).toBeVisible();
 await page.keyboard.press('i');
 await expect(page.getByRole('button',{name:'Independent',exact:true})).toHaveAttribute('aria-pressed','true');
 await page.keyboard.press('Enter');
 await expect(page.getByText('All 2 results recorded',{exact:true})).toBeVisible();
});

test('Upcoming exam date shows countdown and daily pace on Today Study Plan and launches exam-scoped practice',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Exam Pacing Course'}})).json()).id;
 const mod1=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 1 — Contour Integrals'}})).json()).id;
 const mod2=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 2 — Conformal Maps'}})).json()).id;

 for(let i=1;i<=3;i++){
  await request.post('/api/modules/'+mod1+'/questions',{
   data:{
    source:'Homework',
    label:`Contour HW ${i}`,
    group_name:'Contour Integrals',
    statement:`Contour exam scope problem ${i}.`,
    solution:`Contour solution ${i}.`,
   },
  });
 }
 await request.post('/api/modules/'+mod2+'/questions',{
  data:{
   source:'Homework',
   label:'Conformal HW 1',
   group_name:'Conformal Maps',
   statement:'Out-of-scope conformal mapping question.',
   solution:'Conformal solution.',
  },
 });

 const futureDate=new Date(Date.now()+14*86400000).toISOString().slice(0,10);

 await page.goto('/');
 await page.getByRole('tab',{name:'Study Plan',exact:true}).click();
 const examsStrip=page.getByRole('region',{name:'Upcoming Exams'});
 await expect(examsStrip).toBeVisible();
 await examsStrip.getByRole('button',{name:'+ Add Exam Date'}).click();

 const modal=page.getByRole('dialog',{name:'Add Exam Date'});
 await expect(modal).toBeVisible();
 await modal.getByLabel('Exam course').selectOption(String(course));
 await modal.getByLabel('Exam title').fill('Midterm 2');
 await modal.getByLabel('Exam date').fill(futureDate);
 await modal.getByLabel('Module 1 — Contour Integrals').check();
 await modal.getByRole('button',{name:'Save Exam Date'}).click();
 await expect(modal).toHaveCount(0);

 // Countdown, mastered fraction, daily pace, and On track pill appear on Today's Study Plan
 const examCard=examsStrip.locator('.cc-exam-card',{hasText:'Midterm 2'});
 await expect(examCard).toBeVisible();
 await expect(examCard).toContainText('14 days left');
 await expect(examCard).toContainText('0/1 module mastered');
 await expect(examCard).toContainText('min/day');
 await expect(examCard).toContainText('On track');
 await expect(examCard).toContainText('Scope: Module 1 — Contour Integrals');

 // 1-click Practice Exam Modules -> launches persisted interleaved session scoped to Module 1
 await examCard.getByRole('button',{name:'Practice Exam Modules →'}).click();
 const player=page.locator('.dojo-player');
 await expect(player).toBeVisible();
 await expect(player).toContainText('Interleaved · Cues hidden');
 await expect(player).toContainText('Contour exam scope problem');
 await expect(player).not.toContainText('Out-of-scope conformal mapping question');

 // Verify active interleaved session persisted with only mod1 in source_module_ids
 const activeInt=await (await request.get(`/api/courses/${course}/dojo/interleaved-sessions/active`)).json();
 expect(activeInt.session).not.toBeNull();
 expect(activeInt.session.source_module_ids).toEqual([mod1]);
});

test('Concepts Map view renders topological SVG DAG, highlights chains, shows action bar, and Inspect in List expands node',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Concept Map DAG Demo'}})).json()).id;
 const mod1=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 1: Calculus Core'}})).json()).id;
 const mod2=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 2: Series & Algebra'}})).json()).id;
 const secDiff=(await (await request.post('/api/modules/'+mod1+'/sections',{data:{name:'Derivatives Guide'}})).json()).id;
 await request.put('/api/sections/'+secDiff,{data:{guide:'# Derivatives Guide\n\nDifferentiation rules and chain rule intuition.'}});

 // Create a 3-node prerequisite chain + 1 isolated node
 const cLimits=(await (await request.post('/api/courses/'+course+'/concepts',{
  data:{title:'Limits & Continuity',description:'Epsilon-delta limits.',module_id:mod1}
 })).json());
 const cDiff=(await (await request.post('/api/courses/'+course+'/concepts',{
  data:{title:'Differentiation',description:'Rates of change and tangent slopes.',module_id:mod1,guide_section_id:secDiff,prerequisites:[cLimits.id]}
 })).json());
 const cTaylor=(await (await request.post('/api/courses/'+course+'/concepts',{
  data:{title:'Taylor Series',description:'Local polynomial expansions.',module_id:mod2,prerequisites:[cDiff.id]}
 })).json());
 const cDet=(await (await request.post('/api/courses/'+course+'/concepts',{
  data:{title:'Matrix Determinants',description:'Multilinear alternating volume form.',module_id:mod2}
 })).json());

 await request.patch('/api/concepts/'+cLimits.id,{data:{mastery_score:4.5,stripped_passed:true}});
 await request.patch('/api/concepts/'+cDiff.id,{data:{mastery_score:2.5}});
 await request.patch('/api/concepts/'+cTaylor.id,{data:{mastery_score:1.5,decay_flag:true}});
 await request.patch('/api/concepts/'+cDet.id,{data:{mastery_score:2.0}});

 await request.post('/api/modules/'+mod1+'/drills',{
  data:{
   label:'Chain Rule Drill',
   group_name:'Differentiation',
   statement:'Compute the derivative of $\\sin(x^2)$.',
   solution:'$2x\\cos(x^2)$',
   drill_tier:'apply',
   scaffolding:'stripped',
   concept_id:cDiff.id,
  },
 });

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();
 await page.getByRole('tab',{name:/Concepts/}).click();

 const panel=page.getByLabel('Concept Mastery and Prerequisites');
 await expect(panel).toBeVisible();

 // Default view is List; toggle to Map
 const viewToggle=panel.getByRole('group',{name:'Concept view mode'});
 await expect(viewToggle.getByRole('button',{name:'List',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(viewToggle.getByRole('button',{name:'Map',exact:true})).toHaveAttribute('aria-pressed','false');
 await viewToggle.getByRole('button',{name:'Map',exact:true}).click();
 await expect(viewToggle.getByRole('button',{name:'Map',exact:true})).toHaveAttribute('aria-pressed','true');

 // SVG concept map renders nodes in topological columns with directed prerequisite edges
 const mapRegion=panel.getByRole('region',{name:'Prerequisite Concept Map'});
 await expect(mapRegion).toBeVisible();
 await expect(mapRegion.getByLabel('Concept mastery legend')).toContainText('Mastered');
 await expect(mapRegion.getByLabel('Concept mastery legend')).toContainText('Needs Review');

 const svg=mapRegion.locator('svg.concept-map-svg');
 await expect(svg).toBeVisible();
 await expect(svg.locator('.concept-map-node')).toHaveCount(4);
 await expect(svg.locator('.concept-map-edge')).toHaveCount(2);

 const limitsNode=svg.locator(`.concept-map-node[data-concept-id="${cLimits.id}"]`);
 const diffNode=svg.locator(`.concept-map-node[data-concept-id="${cDiff.id}"]`);
 const taylorNode=svg.locator(`.concept-map-node[data-concept-id="${cTaylor.id}"]`);
 const detNode=svg.locator(`.concept-map-node[data-concept-id="${cDet.id}"]`);

 await expect(limitsNode).toHaveAttribute('data-layer','0');
 await expect(limitsNode).toHaveAttribute('data-status','mastered');
 await expect(diffNode).toHaveAttribute('data-layer','1');
 await expect(diffNode).toHaveAttribute('data-status','learning');
 await expect(taylorNode).toHaveAttribute('data-layer','2');
 await expect(taylorNode).toHaveAttribute('data-status','needs_review');
 await expect(detNode).toHaveAttribute('data-layer','0');

 // Click Differentiation -> highlights full upstream + downstream chain and dims unrelated node
 await diffNode.click();
 await expect(diffNode).toHaveAttribute('data-chain-role','focus');
 await expect(limitsNode).toHaveAttribute('data-chain-role','upstream');
 await expect(taylorNode).toHaveAttribute('data-chain-role','downstream');
 await expect(detNode).toHaveAttribute('data-chain-role','dimmed');

 await expect(svg.locator(`.concept-map-edge[data-edge-from="${cLimits.id}"][data-edge-to="${cDiff.id}"]`))
  .toHaveAttribute('data-edge-state','upstream');
 await expect(svg.locator(`.concept-map-edge[data-edge-from="${cDiff.id}"][data-edge-to="${cTaylor.id}"]`))
  .toHaveAttribute('data-edge-state','downstream');

 // Selected Node Action Bar renders title, mastery, chain pills, Drill, Open Guide, and Inspect in List
 const actionBar=mapRegion.getByRole('region',{name:'Selected concept actions'});
 await expect(actionBar).toBeVisible();
 await expect(actionBar.getByRole('heading',{name:'Differentiation'})).toBeVisible();
 await expect(actionBar).toContainText('2.5 / 5');
 await expect(actionBar.getByRole('button',{name:/Limits & Continuity/})).toBeVisible();
 await expect(actionBar.getByRole('button',{name:/Taylor Series/})).toBeVisible();
 await expect(actionBar.getByRole('button',{name:'Drill Concept →',exact:true})).toBeVisible();
 await expect(actionBar.getByRole('button',{name:'Open Guide →',exact:true})).toBeVisible();
 await expect(actionBar.getByRole('button',{name:'Inspect in List',exact:true})).toBeVisible();

 // Map respects active status filter
 await panel.getByRole('button',{name:'Mastered',exact:true}).click();
 await expect(svg.locator('.concept-map-node')).toHaveCount(1);
 await expect(svg.locator('.concept-map-edge')).toHaveCount(0);
 await panel.getByRole('button',{name:'All',exact:true}).click();
 await expect(svg.locator('.concept-map-node')).toHaveCount(4);

 // Click Differentiation and Inspect in List -> switches back to List with Differentiation expanded & highlighted
 await diffNode.click();
 await expect(actionBar).toBeVisible();
 await actionBar.getByRole('button',{name:'Inspect in List',exact:true}).click();

 await expect(viewToggle.getByRole('button',{name:'List',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(panel.locator('svg.concept-map-svg')).toHaveCount(0);
 const diffRow=panel.locator(`.concept-item[data-concept-id="${cDiff.id}"]`);
 await expect(diffRow).toHaveClass(/is-expanded/);
 await expect(diffRow).toHaveClass(/is-highlighted/);
 await expect(panel.getByLabel('Differentiation details')).toBeVisible();
});

test('Learn Source pane overlay drawer preserves reader scroll position and closes cleanly',async({page,request})=>{
 const {course,module,section}=await seed(request,'Overlay drawer scroll demo');
 const longParagraph='A carefully written lecture paragraph explaining sequences and convergence. '.repeat(25);
 await request.put('/api/sections/'+section,{
  data:{
   guide:'# 15.1 Sequences & Series\n\n'+Array.from({length:14},(_,i)=>`Paragraph ${i+1}: ${longParagraph}`).join('\n\n')
  }
 });
 const tinyPng=Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
 );
 const uploadRes=await request.post('/api/modules/'+module+'/sources',{
  multipart:{file:{name:'lecture-notes.png',mimeType:'image/png',buffer:tinyPng}}
 });
 expect(uploadRes.ok()).toBeTruthy();

 // Laptop viewport (<= 1360px) where overlay drawer must never squish reading column
 await page.setViewportSize({width:1280,height:800});
 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();

 const body=page.locator('.reader-body');
 await expect(body).toBeVisible();
 // Scroll partway down the long concept
 const targetScroll=await body.evaluate((el)=>{
  const pos=Math.max(180,Math.floor((el.scrollHeight-el.clientHeight)/2));
  el.scrollTop=pos;
  return el.scrollTop;
 });
 expect(targetScroll).toBeGreaterThan(100);

 // Opening Contents popover must not jump scrollTop
 await page.locator('.reader-contents summary').click();
 expect(await body.evaluate((el)=>el.scrollTop)).toBe(targetScroll);
 await page.locator('.reader-contents summary').click();
 expect(await body.evaluate((el)=>el.scrollTop)).toBe(targetScroll);

 // Opening Source pane renders as an overlay drawer and preserves exact scrollTop
 await page.getByRole('button',{name:'Source pane',exact:true}).click();
 const viewer=page.getByLabel('Original source viewer');
 await expect(viewer).toBeVisible();
 await expect(viewer).toHaveAttribute('data-source-mode','overlay');
 await expect(viewer.locator('img.source-viewer-image')).toBeVisible();
 expect(await body.evaluate((el)=>el.scrollTop)).toBe(targetScroll);

 // Closing Source pane cleanly keeps exact scrollTop
 await page.getByRole('button',{name:'Close source pane',exact:true}).click();
 await expect(viewer).toHaveCount(0);
 expect(await body.evaluate((el)=>el.scrollTop)).toBe(targetScroll);
});

test('Tutor shows active context chip and renders clickable source evidence and ungrounded chips',async({page,request})=>{
 const {course,module,section}=await seed(request,'Tutor evidence chips demo');
 const targetSection=(await (await request.post('/api/modules/'+module+'/sections',{data:{name:'15.2 Convergence Tests'}})).json()).id;
 await request.put('/api/sections/'+targetSection,{
  data:{guide:'# Convergence Tests\n\nUse the Ratio Test when factorials appear.'}
 });

 let callCount=0;
 await page.route('**/api/tutor/stream',async route=>{
  callCount+=1;
  if(callCount===1){
   const sse=[
    'event: delta\ndata: '+JSON.stringify({text:'Use the Ratio Test from Section 15.2 and check $\\lim |a_{n+1}/a_n| < 1$.'})+'\n\n',
    'event: done\ndata: '+JSON.stringify({
     id:801,
     text:'Use the Ratio Test from Section 15.2 and check $\\lim |a_{n+1}/a_n| < 1$.',
     mode:'explain',
     persona:'standard_tutor',
     tool_events:[{call_id:'v1',name:'verify_math',badge:'Verified math via SymPy',summary:'SymPy: Correct',ok:true}],
     grounded:true,
     citations:[
      {
       kind:'guide_section',
       grounded:true,
       label:'From 15.2 Convergence Tests',
       module_id:module,
       section_id:targetSection,
       section_name:'15.2 Convergence Tests',
       detail:'Quoted via guide lookup'
      },
      {
       kind:'sympy_verified',
       grounded:true,
       label:'Verified with SymPy',
       detail:'SymPy: Correct'
      }
     ],
     proposals:[]
    })+'\n\n'
   ].join('');
   await route.fulfill({status:200,headers:{'content-type':'text/event-stream'},body:sse});
  } else {
   const sse=[
    'event: delta\ndata: '+JSON.stringify({text:'Outside your notes, Stirling approximates $n!$.'})+'\n\n',
    'event: done\ndata: '+JSON.stringify({
     id:802,
     text:'Outside your notes, Stirling approximates $n!$.',
     mode:'explain',
     persona:'standard_tutor',
     tool_events:[],
     grounded:false,
     citations:[
      {
       kind:'ungrounded',
       grounded:false,
       label:'General explanation · not directly quoted from uploaded source'
      }
     ],
     proposals:[]
    })+'\n\n'
   ].join('');
   await route.fulfill({status:200,headers:{'content-type':'text/event-stream'},body:sse});
  }
 });

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Module 12',exact:false}).first().click();

 // Active Context Chip clearly shows Reading · First concept
 const contextChip=page.locator('.tutor-context-chip');
 await expect(contextChip).toBeVisible();
 await expect(contextChip).toContainText('Reading');
 await expect(contextChip.locator('strong')).toHaveText('First concept');

 // First streamed turn: grounded guide citation + SymPy evidence chip
 await page.getByRole('textbox',{name:'Ask tutor',exact:true}).fill('Which test handles factorials?');
 await page.getByRole('button',{name:'Send ↑'}).click();

 const evidence=page.locator('.tutor-citations').first();
 await expect(evidence).toBeVisible();
 const jumpChip=evidence.locator('button.citation-guide');
 await expect(jumpChip).toContainText('From 15.2 Convergence Tests');
 await expect(jumpChip).toContainText('View passage →');
 await expect(evidence.locator('.citation-sympy')).toContainText('Verified with SymPy');

 // Second streamed turn: ungrounded fallback chip
 await page.getByRole('textbox',{name:'Ask tutor',exact:true}).fill('What is Stirling approximation?');
 await page.getByRole('button',{name:'Send ↑'}).click();
 await expect(page.locator('.citation-ungrounded')).toContainText('General explanation · not directly quoted from uploaded source');

 // Clicking the guide citation chip jumps directly to 15.2 Convergence Tests in Learn
 await jumpChip.click();
 await expect(page.getByLabel('Reading content')).toContainText('Use the Ratio Test when factorials appear.');
});

test('In-Dojo Review Concept drawer opens in 1 click (button & c), pauses timer, navigates prereqs & tabs, and closes via Esc',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Concept Drawer E2E'}})).json()).id;
 const mod1=(await (await request.post(`/api/courses/${course}/modules`,{data:{name:'Module 1: Vector Spaces'}})).json()).id;
 const mod2=(await (await request.post(`/api/courses/${course}/modules`,{data:{name:'Module 2: Diagonalization'}})).json()).id;

 // Import Module 1 (Prerequisite: Basis)
 const m1Manifest={
  schema_version:2,
  course:'Concept Drawer E2E',
  module:{name:'Module 1: Vector Spaces'},
  sections:[
   {
    name:'1.1 Basis & Dimension',
    guide_markdown:'# Basis & Dimension\n\nA basis is linearly independent and spans $V$.',
   },
  ],
  concepts:[
   {
    slug:'basis',
    title:'Basis',
    description:'Minimal spanning set of a vector space.',
    guide_section:'1.1 Basis & Dimension',
   },
  ],
  exam_reference:[
   {
    problem_type:'Verify Subspace Basis',
    concept:'basis',
    cue:'Prove a set of vectors forms a basis',
    key_formula:'$$\\operatorname{span}(B) = V \\text{ and linearly independent}$$',
    conditions:'Finite-dimensional vector space $V$',
    annotated_steps:[
     {math:'$\\operatorname{rref}([v_1 \\dots v_k])$',why:'Pivot in every column proves linear independence'},
    ],
    common_trap_check:'Checking span without verifying linear independence.',
   },
  ],
 };
 const prev1=await request.post(`/api/modules/${mod1}/bundle/preview`,{multipart:{manifest_json:JSON.stringify(m1Manifest)}});
 expect(prev1.status(),await prev1.text()).toBe(200);
 const imp1=await request.post(`/api/modules/${mod1}/bundle/import`,{data:{preview_id:(await prev1.json()).preview_id,merge_policy:'safe_merge'}});
 expect(imp1.status()).toBe(200);

 // Import Module 2 (Target: Diagonalization, depends on Basis)
 const m2Manifest={
  schema_version:2,
  course:'Concept Drawer E2E',
  module:{name:'Module 2: Diagonalization'},
  sections:[
   {
    name:'2.1 Eigen-Diagonalization',
    guide_markdown:'# Eigen-Diagonalization\n\nWrite $A = PDP^{-1}$ using a basis of eigenvectors.',
   },
  ],
  concepts:[
   {
    slug:'diagonalization',
    title:'Diagonalization',
    description:'Factoring a square matrix into eigenvector basis and diagonal eigenvalues.',
    guide_section:'2.1 Eigen-Diagonalization',
    prerequisites:['basis'],
   },
  ],
  sparring_drills:[
   {
    label:'Diag Cold-Start 1',
    concept:'diagonalization',
    group_name:'Diagonalization',
    drill_tier:'derive',
    scaffolding:'stripped',
    statement:'Factor $A = \\begin{pmatrix}2 & 1\\\\0 & 3\\end{pmatrix}$ into $PDP^{-1}$ from scratch.',
    solution:'Eigenvalues are $2$ and $3$; construct $P$ from eigenvectors.',
   },
  ],
  exam_reference:[
   {
    problem_type:'Diagonalize Matrix A',
    concept:'diagonalization',
    cue:'Find invertible P and diagonal D with A = PDP^{-1}',
    key_formula:'$$A = P D P^{-1}$$',
    conditions:'$n$ linearly independent eigenvectors exist',
    annotated_steps:[
     {math:'$\\det(A - \\lambda I) = 0$',why:'Find characteristic eigenvalues'},
     {math:'$(A - \\lambda I)v = 0$',why:'Compute eigenvector basis for each eigenvalue'},
    ],
    common_trap_check:'Column order in P must match diagonal order in D.',
   },
  ],
 };
 const prev2=await request.post(`/api/modules/${mod2}/bundle/preview`,{multipart:{manifest_json:JSON.stringify(m2Manifest)}});
 expect(prev2.status(),await prev2.text()).toBe(200);
 const imp2=await request.post(`/api/modules/${mod2}/bundle/import`,{data:{preview_id:(await prev2.json()).preview_id,merge_policy:'safe_merge'}});
 expect(imp2.status()).toBe(200);

 // Seed an open P0 Error Bank entry on Diagonalization so "Your Past Traps" renders
 const concepts=await (await request.get(`/api/courses/${course}/concepts`)).json();
 const diagConcept=concepts.find((c:any)=>c.slug==='diagonalization');
 expect(diagConcept).toBeTruthy();
 const ebRes=await request.post(`/api/courses/${course}/error-bank`,{
  data:{
   module_id:mod2,
   concept_id:diagConcept.id,
   severity:'P0',
   error_tag:'concept_confusion',
   summary:'Swapped eigenvector columns relative to diagonal eigenvalues',
  },
 });
 expect(ebRes.status()).toBe(200);

 // Start an interleaved session with hidden cues (pre-reveal)
 const sessRes=await request.post(`/api/courses/${course}/dojo/interleaved-sessions`,{
  data:{
   module_ids:[mod2],
   quota:1,
   mode:'cold_start_sparring',
   strategy:'Smart',
   hide_module_cues:true,
   replace_active:true,
  },
 });
 expect(sessRes.status(),await sessRes.text()).toBe(200);

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();

 // Verify we are on the hidden-cues Dojo question with timer running
 await expect(page.getByText('Module & topic cues hidden')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Diag Cold-Start 1'})).toBeVisible();
 const timer=page.getByLabel('Solve timer');
 await expect(timer).toHaveAttribute('data-paused','false');

 // Click Review Concept -> opens immediately in 1 click (NO confirmation prompt!)
 await page.getByRole('button',{name:'Review Concept',exact:true}).click();
 const drawer=page.getByRole('dialog',{name:'Concept review'});
 await expect(drawer).toBeVisible();

 // Timer auto-pauses while drawer is open and stays frozen
 await expect(timer).toHaveAttribute('data-paused','true');
 const frozenTime=await timer.locator('.timer-readout').textContent();
 await page.waitForTimeout(1200);
 expect(await timer.locator('.timer-readout').textContent()).toBe(frozenTime);

 // Drawer shows active concept, Assisted indicator, Your Past Traps, and Quick Formula by default
 await expect(drawer.getByRole('heading',{name:'Diagonalization'})).toBeVisible();
 await expect(drawer.getByText('Concept reviewed · Assisted')).toBeVisible();
 const traps=drawer.getByRole('region',{name:'Your Past Traps'});
 await expect(traps).toBeVisible();
 await expect(traps).toContainText('Swapped eigenvector columns relative to diagonal eigenvalues');
 await expect(drawer.getByRole('tab',{name:/Quick Formula/})).toHaveAttribute('aria-selected','true');
 await expect(drawer).toContainText('Diagonalize Matrix A');
 await expect(drawer).toContainText('Find characteristic eigenvalues');
 await expect(drawer).toContainText('Column order in P must match diagonal order in D.');

 // Switch to Guide Section tab -> renders Learn section inline + Open in Learn link
 await drawer.getByRole('tab',{name:'Guide Section',exact:true}).click();
 await expect(drawer).toContainText('2.1 Eigen-Diagonalization');
 await expect(drawer).toContainText('using a basis of eigenvectors');
 await expect(drawer.getByRole('button',{name:'Open in Learn ↗'})).toBeVisible();

 // Click prerequisite pill "Basis" inside drawer -> updates in place with Back link & Basis card
 await drawer.getByRole('button',{name:/Basis/}).click();
 await expect(drawer.getByRole('heading',{name:'Basis',exact:true})).toBeVisible();
 await expect(drawer.getByRole('button',{name:'← Back to Diagonalization'})).toBeVisible();
 await expect(drawer).toContainText('Verify Subspace Basis');
 await expect(drawer).toContainText('Pivot in every column proves linear independence');

 // Go back to primary concept
 await drawer.getByRole('button',{name:'← Back to Diagonalization'}).click();
 await expect(drawer.getByRole('heading',{name:'Diagonalization'})).toBeVisible();

 // Close via Esc -> back to exact question, timer resumes, Assisted indicator & suggestion visible
 await page.keyboard.press('Escape');
 await expect(drawer).toHaveCount(0);
 await expect(page.getByRole('heading',{name:'Diag Cold-Start 1'})).toBeVisible();
 await expect(timer).toHaveAttribute('data-paused','false');
 await expect(page.locator('.question-meta .concept-reviewed-pill')).toContainText('Concept reviewed · Assisted');
 const assistedBtn=page.locator('.result-action.assisted');
 await expect(assistedBtn).toHaveAttribute('data-suggested','true');
 await expect(assistedBtn).toContainText('Suggested');

 // Open Shortcuts (?) bar -> documents c Review concept, and pressing c re-opens drawer
 await page.getByRole('button',{name:'Shortcuts (?)'}).click();
 await expect(page.getByRole('region',{name:'Dojo keyboard shortcuts'})).toContainText('Review concept');
 await page.keyboard.press('c');
 await expect(drawer).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(drawer).toHaveCount(0);
});

test('In-Dojo Review Concept is locked in active Exam mode and unpenalized post-reveal',async({page,request})=>{
 const {course,module,section}=await seed(request,'Concept Review Exam Lock E2E');
 await request.put(`/api/sections/${section}`,{
  data:{guide:'# Vectors\n\nCheck orthogonality via $u \\cdot v = 0$.'},
 });

 // 1) Active Exam session -> Review Concept is locked/disabled and c shortcut does nothing
 const examSessRes=await request.post(`/api/modules/${module}/sessions`,{
  data:{quota:1,strategy:'Exam',mode:'original_bank',replace_active:true},
 });
 expect(examSessRes.status()).toBe(200);

 await page.goto('/');
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();
 await page.getByRole('tab',{name:/By Module/}).click();
 await page.getByRole('button',{name:'Resume →',exact:true}).click();

 const lockedBtn=page.getByRole('button',{name:'Review Concept (Locked in Exam mode)'});
 await expect(lockedBtn).toBeVisible();
 await expect(lockedBtn).toBeDisabled();
 await expect(lockedBtn).toContainText('Locked in Exam mode');
 await page.keyboard.press('c');
 await expect(page.getByRole('dialog',{name:'Concept review'})).toHaveCount(0);

 // 2) Regular Smart session -> reveal FIRST, then open Review Concept -> zero Assisted penalty!
 const smartSessRes=await request.post(`/api/modules/${module}/sessions`,{
  data:{quota:1,strategy:'Smart',mode:'original_bank',replace_active:true},
 });
 expect(smartSessRes.status()).toBe(200);

 await page.reload();
 await openStudioView(page,'Learn','Courses');
 await page.getByLabel('Select course').selectOption(String(course));
 await page.getByRole('button',{name:'Practice Dojo',exact:false}).first().click();
 await page.getByRole('tab',{name:/By Module/}).click();
 await page.getByRole('button',{name:'Resume →',exact:true}).click();

 await page.getByRole('button',{name:'Check solution',exact:true}).click();
 await expect(page.getByRole('button',{name:'Hide solution',exact:true})).toBeVisible();

 // Open Review Concept post-reveal via c shortcut
 await page.keyboard.press('c');
 const drawer=page.getByRole('dialog',{name:'Concept review'});
 await expect(drawer).toBeVisible();
 await expect(drawer.getByText('Concept reviewed · Assisted')).toHaveCount(0);
 await expect(drawer).toContainText('Check orthogonality via');
 await page.keyboard.press('Escape');
 await expect(drawer).toHaveCount(0);

 // Zero Assisted indicator or suggestion on question card
 await expect(page.locator('.question-meta .concept-reviewed-pill')).toHaveCount(0);
 await expect(page.locator('.result-action.assisted')).not.toHaveAttribute('data-suggested','true');
});

test('Unified Today front door shows clean 11-tab nav, live domain cards, custom routine delete, Study Plan switch, and Cmd+K learning search',async({page,request})=>{
 const course=(await (await request.post('/api/courses',{data:{name:'Vector Calculus'}})).json()).id;
 const mod=(await (await request.post('/api/courses/'+course+'/modules',{data:{name:'Module 10 — Stokes'}})).json()).id;
 await request.post('/api/modules/'+mod+'/sections',{data:{name:'Curl and Flux'}});
 await request.post('/api/modules/'+mod+'/questions',{
  data:{source:'Homework',label:'Stokes Q1',group_name:'Stokes',statement:'Evaluate flux integral.',solution:'2 pi'},
 });
 const futureExam=new Date(Date.now()+12*86400000).toISOString().slice(0,10);
 await request.post(`/api/courses/${course}/exams`,{
  data:{title:'Stokes Midterm',exam_date:futureExam,module_ids:[mod]},
 });

 const pid=await ensureLearningFixture(request);
 const firstTask=(await (await request.get(`/api/learning/paths/${pid}`)).json()).tasks[0];
 await request.post(`/api/learning/tasks/${firstTask.id}/progress`,{
  data:{done:false,minutes:20,resume:'18:40'},
 });
 await request.put(`/api/learning/tasks/${firstTask.id}/playback`,{
  data:{seconds:1120,url:firstTask.url},
 });

 await page.goto('/');

 // Clean 5-domain Studio Shell nav: Today | Learn | Library | Strategy | Life (no Dashboard button, no sub-nav on Today)
 const nav=page.getByRole('navigation',{name:'Application navigation'});
 await expect(nav.getByRole('button')).toHaveCount(5);
 await expect(nav.getByRole('button',{name:'Today',exact:true})).toHaveAttribute('aria-current','page');
 await expect(nav.getByRole('button',{name:'Learn',exact:true})).toBeVisible();
 await expect(nav.getByRole('button',{name:'Library',exact:true})).toBeVisible();
 await expect(nav.getByRole('button',{name:'Strategy',exact:true})).toBeVisible();
 await expect(nav.getByRole('button',{name:'Life',exact:true})).toBeVisible();
 await expect(nav.getByRole('button',{name:'Dashboard',exact:true})).toHaveCount(0);
 await expect(page.locator('.studio-subnav')).toHaveCount(0);

 // Daily Rhythm default view with hero, 7-day strip, and live domain context
 await expect(page.getByRole('heading',{name:'Make today meaningful.'})).toBeVisible();
 await expect(page.locator('.today-rhythm-strip .today-rhythm-day')).toHaveCount(7);
 await expect(page.locator('.today-item[data-domain="meditation"]')).toContainText('min ready');
 await expect(page.locator('.today-item[data-domain="learning"]')).toContainText('resume 18:40');
 await expect(page.locator('.today-item[data-domain="learning"]')).toContainText('20/60 min today');

 // Add and delete a custom routine inside Customize your rhythm
 await page.getByText('Customize your rhythm').click();
 await expect(page.locator('.routine-editor').first()).toBeVisible();
 await page.getByPlaceholder('Add a personal routine').fill('Evening stretch');
 await page.getByRole('button',{name:'Add routine',exact:true}).click();
 const stretchRow=page.locator('.routine-editor').filter({has:page.locator('input[value="Evening stretch"]')});
 await expect(stretchRow).toBeVisible();
 await stretchRow.getByRole('button',{name:'Delete',exact:true}).click();
 await stretchRow.getByRole('button',{name:'Confirm delete',exact:true}).click();
 await expect(stretchRow).toHaveCount(0);

 // Segmented switch: Daily Rhythm | Study Plan
 await page.getByRole('tab',{name:'Study Plan',exact:true}).click();
 await expect(page.getByRole('heading',{name:"Today's Study Plan"})).toBeVisible();
 await page.getByRole('tab',{name:'Daily',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Make today meaningful.'})).toBeVisible();

 // Cmd+K Global Search surfaces Continuous Learning tasks
 await page.getByRole('button',{name:'Search (⌘K)'}).click();
 const dialog=page.getByRole('dialog',{name:'Global search'});
 await dialog.getByRole('searchbox').fill('Makemore');
 await expect(dialog.locator('[data-result-kind="learning_task"]').first()).toBeVisible();
 await page.keyboard.press('Escape');
});

test('Meditation Sanctuary supports breathing cadence, selectable ending bells, persistence, timer completion, 28-day heatmap, and reflection/library CRUD',async({page})=>{
 const consoleErrors:string[]=[];
 const pageErrors:string[]=[];
 page.on('console',msg=>{if(msg.type()==='error')consoleErrors.push(msg.text());});
 page.on('pageerror',err=>pageErrors.push(err.message));

 await page.goto('/');
 await openStudioView(page,'Life','Meditation');
 await expect(page.getByRole('heading',{name:'Meditation',exact:true})).toBeVisible();

 // Ending bell selector renders all 5 options with Tibetan Singing Bowl selected by default
 const bellGroup=page.getByRole('group',{name:'Ending bell'});
 const expectedBells=[
  'Tibetan Singing Bowl',
  'Temple Rin Bell',
  'Soft Pentatonic Chime',
  'Three Gentle Bowls',
  'Silent',
 ];
 await expect(bellGroup.getByRole('button')).toHaveCount(expectedBells.length);
 for(const label of expectedBells){
  await expect(bellGroup.getByRole('button',{name:label,exact:true})).toBeVisible();
 }
 await expect(bellGroup.getByRole('button',{name:'Tibetan Singing Bowl',exact:true})).toHaveAttribute('aria-pressed','true');

 // Preview default bell, audition multiple bells rapidly, test Silent mode, and verify persistence across reload
 const previewBtn=page.getByRole('button',{name:'Preview bell',exact:true});
 await expect(previewBtn).toBeEnabled();
 await previewBtn.click();
 await expect(page.getByText('Previewing Tibetan Singing Bowl')).toBeVisible();

 await bellGroup.getByRole('button',{name:'Soft Pentatonic Chime',exact:true}).click();
 await expect(bellGroup.getByRole('button',{name:'Soft Pentatonic Chime',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(page.getByText('Previewing Soft Pentatonic Chime')).toBeVisible();

 await bellGroup.getByRole('button',{name:'Three Gentle Bowls',exact:true}).click();
 await expect(page.getByText('Previewing Three Gentle Bowls')).toBeVisible();

 await bellGroup.getByRole('button',{name:'Silent',exact:true}).click();
 await expect(bellGroup.getByRole('button',{name:'Silent',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(previewBtn).toBeDisabled();
 await expect(page.getByText('Silent · visual completion only')).toBeVisible();

 await bellGroup.getByRole('button',{name:'Temple Rin Bell',exact:true}).click();
 await expect(bellGroup.getByRole('button',{name:'Temple Rin Bell',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(previewBtn).toBeEnabled();
 await previewBtn.click();
 await expect(page.getByText('Previewing Temple Rin Bell')).toBeVisible();

 // Reload and confirm ending bell preference persists in localStorage
 await page.reload();
 await openStudioView(page,'Life','Meditation');
 await expect(page.getByRole('group',{name:'Ending bell'}).getByRole('button',{name:'Temple Rin Bell',exact:true})).toHaveAttribute('aria-pressed','true');
 expect(await page.evaluate(()=>window.localStorage.getItem('personal_os.meditation_bell'))).toBe('temple_bell');

 // Select Box 4-4-4-4 breathing cadence & start 5 min meditation timer
 await page.getByRole('button',{name:'5 min',exact:true}).click();
 await page.getByRole('button',{name:'Box 4-4-4-4',exact:true}).click();
 await expect(page.getByRole('button',{name:'Box 4-4-4-4',exact:true})).toHaveAttribute('aria-pressed','true');

 // Start meditation timer -> verify guided halo cue & localStorage persistence across reload
 await page.getByRole('button',{name:'Begin meditation →'}).click();
 await expect(page.getByText('GUIDED · BOX 4-4-4-4')).toBeVisible();
 await expect(page.locator('.meditation-breath-cue')).toContainText(/Inhale|Hold|Exhale/);

 await page.reload();
 await openStudioView(page,'Life','Meditation');
 await expect(page.getByText('GUIDED · BOX 4-4-4-4')).toBeVisible();
 await expect(page.getByRole('button',{name:'Finish session',exact:true})).toBeVisible();

 // Fast-forward active persisted timer to ~1.2s remaining so countdown naturally completes & triggers ending bell
 await page.evaluate(()=>{
  const raw=window.localStorage.getItem('personal-os:meditation-active-v1');
  if(!raw)return;
  const parsed=JSON.parse(raw);
  parsed.startedAt=Date.now()-(parsed.targetMinutes*60*1000-1200);
  window.localStorage.setItem('personal-os:meditation-active-v1',JSON.stringify(parsed));
 });
 await page.reload();
 await openStudioView(page,'Life','Meditation');
 await expect(page.getByRole('heading',{name:'Reflect on your practice.'})).toBeVisible({timeout:6000});

 // Log reflection after natural session completion
 await page.getByPlaceholder(/Thoughts, observations/).fill('Steady breath and quiet focus.');
 await page.getByPlaceholder(/focus, gratitude/).fill('morning, clarity');
 await page.getByRole('button',{name:'Save session',exact:true}).click();

 await expect(page.getByText('Your practice is recorded.')).toBeVisible();
 const heatmap=page.getByLabel('28-day meditation heatmap');
 await expect(heatmap.locator('.meditation-tile')).toHaveCount(28);
 await expect(heatmap.locator('.meditation-tile.has-session')).toHaveCount(1);

 // Reflections tab: edit & delete entry
 await page.getByRole('button',{name:'Reflections',exact:true}).click();
 const entryCard=page.locator('.meditation-entry',{hasText:'Steady breath and quiet focus.'}).first();
 await expect(entryCard).toBeVisible();
 await entryCard.getByRole('button',{name:'Edit',exact:true}).click();
 const entryEditForm=page.locator('.meditation-inline-form');
 await entryEditForm.getByLabel('Reflection notes').fill('Updated calm reflection.');
 await entryEditForm.getByRole('button',{name:'Save changes',exact:true}).click();
 await expect(page.locator('.meditation-entry',{hasText:'Updated calm reflection.'})).toBeVisible();

 const updatedCard=page.locator('.meditation-entry',{hasText:'Updated calm reflection.'}).first();
 await updatedCard.getByRole('button',{name:'Delete',exact:true}).click();
 await updatedCard.getByRole('button',{name:'Confirm delete',exact:true}).click();
 await expect(page.locator('.meditation-entry',{hasText:'Updated calm reflection.'})).toHaveCount(0);

 // Mindfulness library tab: add, edit & delete resource
 await page.getByRole('button',{name:'Mindfulness library',exact:true}).click();
 await page.getByText('Add a resource').click();
 await page.locator('.meditation-add-resource').getByLabel('Title').fill('Peace Is Every Step');
 await page.locator('.meditation-add-resource').getByLabel('Notes').fill('Walking meditation guide.');
 await page.getByRole('button',{name:'Save resource',exact:true}).click();

 const resCard=page.locator('.meditation-entry',{hasText:'Peace Is Every Step'}).first();
 await expect(resCard).toBeVisible();
 await resCard.getByRole('button',{name:'Edit',exact:true}).click();
 const resEditForm=page.locator('.meditation-inline-form');
 await resEditForm.getByLabel('Title').fill('The Miracle of Mindfulness');
 await resEditForm.getByRole('button',{name:'Save changes',exact:true}).click();
 await expect(page.locator('.meditation-entry',{hasText:'The Miracle of Mindfulness'})).toBeVisible();

 const editedResCard=page.locator('.meditation-entry',{hasText:'The Miracle of Mindfulness'}).first();
 await editedResCard.getByRole('button',{name:'Delete',exact:true}).click();
 await editedResCard.getByRole('button',{name:'Confirm delete',exact:true}).click();
 await expect(page.locator('.meditation-entry',{hasText:'The Miracle of Mindfulness'})).toHaveCount(0);

 expect(consoleErrors).toEqual([]);
 expect(pageErrors).toEqual([]);
});

test('Continuous Learning Studio: Map-first overview, locked prereq popover, 1-click Watch auto-load, notes/AI Tutor tabs, Mini-Map, Focus mode, reorder, CRUD, and Cmd+K jump',async({page,request})=>{
 await ensureLearningFixture(request);
 await page.setViewportSize({width:1280,height:800});

 // Mock YouTube iframe API script so embedded seek & auto-load tests stay deterministic & offline-safe
 await page.route('https://www.youtube.com/iframe_api',async route=>{
  await route.fulfill({
   status:200,
   contentType:'application/javascript',
   body:`
    window.YT = {
     Player: function(el, opts){
      this._t = 0;
      this.getCurrentTime = () => this._t;
      this.getPlayerState = () => 2;
      this.seekTo = (s) => { this._t = s; window.__lastLearningSeek = s; };
      this.playVideo = () => {};
      this.destroy = () => {};
      setTimeout(() => opts && opts.events && opts.events.onReady && opts.events.onReady(), 10);
     }
    };
    if (window.onYouTubeIframeAPIReady) window.onYouTubeIframeAPIReady();
   `,
  });
 });

 // Mock Continuous Learning contextual AI Tutor endpoint
 await page.route('**/api/learning/tasks/*/tutor',async route=>{
  const body=route.request().postDataJSON();
  await route.fulfill({
   status:200,
   contentType:'application/json',
   body:JSON.stringify({
    task_id:1,
    text:`Scoped tutor insight (${body.tier}): backpropagation applies the chain rule in reverse topological order.`,
    model:body.tier==='deep'?'gpt-4o':'gpt-4o-mini',
    tier:body.tier,
    usage:{input_tokens:200,output_tokens:60},
    estimated_cost:0.0002,
    seconds:body.current_seconds ?? 90,
   }),
  });
 });

 await page.goto('/');
 const nav=page.getByRole('navigation',{name:'Application navigation'});
 await openStudioView(page,'Learn','Continuous Learning');
 await expect(page.locator('main.learning-page')).toHaveAttribute('data-workspace-mode','overview');

 // 1. Create a fresh custom learning path & edit its goal + daily_minutes via Path Settings popover
 await page.getByRole('button',{name:'Path settings',exact:true}).click();
 const settingsPopover=page.getByRole('dialog',{name:'Path settings'});
 await settingsPopover.getByLabel('New path title').fill('Neural Systems Studio');
 await settingsPopover.getByRole('button',{name:'Add path',exact:true}).click();

 await page.getByRole('button',{name:'Path settings',exact:true}).click();
 await page.getByRole('dialog',{name:'Path settings'}).getByRole('button',{name:'Edit path',exact:true}).click();
 const editPathModal=page.getByRole('dialog',{name:'Edit learning path'});
 await editPathModal.getByLabel('Learning goal').fill('Master autograd internals and compiler passes.');
 await editPathModal.getByLabel('Daily study target (minutes)').fill('45');
 await editPathModal.getByRole('button',{name:'Save path',exact:true}).click();
 await expect(editPathModal).toHaveCount(0);

 // Verify inline pace pill + Goal & Daily Pace popover
 await expect(page.getByTestId('learning-daily-pace')).toHaveText('0/45m today');
 await page.getByTestId('learning-pace-pill').click();
 const paceDialog=page.getByRole('dialog',{name:'Goal and daily study pace'});
 await expect(paceDialog).toContainText('Master autograd internals and compiler passes.');
 await expect(paceDialog.getByTestId('learning-daily-pace-detail')).toHaveText('0 / 45 min today');
 await page.keyboard.press('Escape');
 await expect(paceDialog).toHaveCount(0);

 // 2. Add two linked resources (video foundation -> dependent article) + optional book
 const createdPath=(await (await request.get('/api/learning/paths')).json()).find((p:any)=>p.title==='Neural Systems Studio');
 expect(createdPath).toBeTruthy();
 const t1Res=await request.post(`/api/learning/paths/${createdPath.id}/tasks`,{
  data:{
   title:'Autograd Engine Lecture',
   url:'https://www.youtube.com/watch?v=VMj-3S1tku0',
   kind:'Video',
   estimate:90,
   optional:false,
   dependencies:[],
  },
 });
 const t1Id=(await t1Res.json()).id;
 const t2Res=await request.post(`/api/learning/paths/${createdPath.id}/tasks`,{
  data:{
   title:'Triton Kernel Walkthrough',
   url:'https://example.com/triton-kernels',
   kind:'Article',
   estimate:60,
   optional:false,
   dependencies:[t1Id],
  },
 });
 const t2Id=(await t2Res.json()).id;
 await request.post(`/api/learning/paths/${createdPath.id}/tasks`,{
  data:{
   title:'GPU Architecture Companion',
   url:'https://example.com/gpu-book',
   kind:'Book',
   estimate:180,
   optional:true,
   dependencies:[t1Id],
  },
 });

 await page.reload();
 const pathSelect=page.getByLabel('Learning path',{exact:true});
 await expect(pathSelect).toBeVisible();
 await pathSelect.selectOption(String(createdPath.id));

 // 3. Map-first default landing with ZERO dimmed nodes at rest
 await expect(page.getByRole('tab',{name:'Map',exact:true})).toHaveAttribute('aria-selected','true');
 const svgMap=page.getByRole('region',{name:'Learning Prerequisite Roadmap'});
 await expect(svgMap).toBeVisible();
 await expect(svgMap.locator('.learning-map-node')).toHaveCount(3);
 await expect(svgMap.locator('.concept-map-edge')).toHaveCount(2);
 await expect(svgMap.locator(`.learning-map-node[data-task-id="${t1Id}"]`)).toHaveAttribute('data-status','ready');
 await expect(svgMap.locator(`.learning-map-node[data-task-id="${t2Id}"]`)).toHaveAttribute('data-status','locked');
 await expect(svgMap.locator('.learning-map-node.is-role-dimmed')).toHaveCount(0);
 const opacities=await svgMap.locator('.learning-map-node').evaluateAll(els=>els.map(el=>getComputedStyle(el).opacity));
 expect(opacities).toEqual(['1','1','1']);

 // 4. Clicking a LOCKED node stays on Map & opens inline prerequisite popover -> clicking prereq chip opens Watch Mode
 await svgMap.locator(`.learning-map-node[data-task-id="${t2Id}"]`).click();
 await expect(page.locator('main.learning-page')).toHaveAttribute('data-workspace-mode','overview');
 const lockedPopover=page.getByRole('dialog',{name:'Locked resource prerequisites'});
 await expect(lockedPopover).toBeVisible();
 await expect(lockedPopover).toContainText('Triton Kernel Walkthrough');
 await lockedPopover.getByRole('button',{name:/Autograd Engine Lecture/}).click();

 // 5. Watch Mode opens with 1-click auto-loaded YouTube player 100% visible above the fold on 1280x800 and 1440x900
 await expect(page.locator('main.learning-page')).toHaveAttribute('data-workspace-mode','watch');
 await expect(page.getByTestId('learning-theater-title')).toHaveText('Autograd Engine Lecture');
 const videoPlayer=page.getByTestId('learning-video-player');
 await expect(videoPlayer).toBeVisible();
 for (const vp of [{width:1280,height:800},{width:1440,height:900}]) {
  await page.setViewportSize(vp);
  const box=await videoPlayer.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y+box!.height).toBeLessThanOrEqual(vp.height);
  expect(box!.width/box!.height).toBeGreaterThan(1.65);
 }
 await page.setViewportSize({width:1280,height:800});

 // Return to Map via Esc and confirm direct 1-click Ready Map node -> Watch Mode auto-load
 await page.keyboard.press('Escape');
 await expect(page.locator('main.learning-page')).toHaveAttribute('data-workspace-mode','overview');
 await svgMap.locator(`.learning-map-node[data-task-id="${t1Id}"]`).click();
 await expect(page.locator('main.learning-page')).toHaveAttribute('data-workspace-mode','watch');
 await expect(page.getByTestId('learning-video-player')).toBeVisible();

 // 6. Tabbed Companion (Notes): add clickable [1:30] timestamped note, click it to seek, then delete it
 await page.getByLabel('Note timestamp').fill('1:30');
 await page.getByLabel('Timestamped note text').fill('Accumulate gradients with += on shared nodes');
 await page.getByRole('button',{name:'Save',exact:true}).click();
 const tsPill=page.getByRole('button',{name:'[1:30]',exact:true});
 await expect(tsPill).toBeVisible();
 await expect(page.locator('.learning-note-card')).toContainText('Accumulate gradients with += on shared nodes');

 // Click [1:30] -> seeks embedded player & updates saved playback position to 1:30 (90s)
 await tsPill.click();
 await expect(page.getByTestId('learning-video-player')).toBeVisible();
 await expect.poll(async()=>{
  const tasks=(await (await request.get(`/api/learning/paths/${createdPath.id}`)).json()).tasks;
  return tasks.find((t:any)=>t.id===t1Id).playback_seconds;
 }).toBe(90);

 // Delete timestamped note
 await page.locator('.learning-note-card').first().getByRole('button',{name:/Delete note/}).click();
 await expect(tsPill).toHaveCount(0);

 // 7. Tabbed Companion (AI Tutor tab) -> Ask -> 1-click Save as note -> verify in Notes tab
 await page.getByRole('tab',{name:'AI Tutor',exact:true}).click();
 await page.getByLabel('Ask Continuous Learning AI Tutor').fill('Explain why reverse topological order is needed.');
 await page.getByRole('button',{name:'Ask Tutor',exact:true}).click();
 await expect(page.locator('.learning-tutor-msg.is-assistant')).toContainText('reverse topological order');
 await page.getByRole('button',{name:'Save as note',exact:true}).click();
 await expect(page.getByRole('button',{name:'Saved to notes ✓',exact:true})).toBeVisible();
 await page.getByRole('tab',{name:/Notes/}).click();
 await expect(page.locator('.learning-note-card')).toContainText('reverse topological order');

 // 8. Watch Topbar Pace Pill quick logging (+15m -> 15/45m)
 await page.getByTestId('learning-daily-pace').click();
 const watchPacePopover=page.getByRole('dialog',{name:'Daily study pace'});
 await watchPacePopover.getByRole('button',{name:'+15m',exact:true}).click();
 await expect(watchPacePopover.getByTestId('learning-daily-pace-detail')).toHaveText('15 / 45 min today');
 await expect(page.getByTestId('learning-daily-pace')).toHaveText('15/45m');
 await page.keyboard.press('Escape');

 // 9. Watch Mode Navigation: Prev/Next, Mini-Map drawer (M), Focus mode (F), and ← Map (Esc)
 await page.getByRole('button',{name:/Next:/}).click();
 await expect(page.getByTestId('learning-theater-title')).toHaveText('Triton Kernel Walkthrough');
 await page.getByRole('button',{name:/Previous:/}).click();
 await expect(page.getByTestId('learning-theater-title')).toHaveText('Autograd Engine Lecture');

 // Mini-Map slide-over drawer via M shortcut -> click node to jump
 await page.keyboard.press('m');
 const miniMapDrawer=page.getByRole('dialog',{name:'Mini-Map navigation drawer'});
 await expect(miniMapDrawer).toBeVisible();
 await miniMapDrawer.locator(`.learning-map-node[data-task-id="${t2Id}"]`).click();
 await expect(miniMapDrawer).toHaveCount(0);
 await expect(page.getByTestId('learning-theater-title')).toHaveText('Triton Kernel Walkthrough');

 // Focus mode via F shortcut hides the global header & sub-nav; pressing F again restores both
 const globalHeader=page.locator('header.global-header');
 const studioSubnav=page.locator('nav.studio-subnav');
 await expect(globalHeader).toBeVisible();
 await expect(studioSubnav).toBeVisible();
 await page.keyboard.press('f');
 await expect(page.locator('.app-shell')).toHaveClass(/app-focus-mode/);
 await expect(globalHeader).not.toBeVisible();
 await expect(studioSubnav).not.toBeVisible();
 await page.keyboard.press('f');
 await expect(page.locator('.app-shell')).not.toHaveClass(/app-focus-mode/);
 await expect(globalHeader).toBeVisible();
 await expect(studioSubnav).toBeVisible();

 // Return to Map Overview via Esc
 await page.keyboard.press('Escape');
 await expect(page.locator('main.learning-page')).toHaveAttribute('data-workspace-mode','overview');

 // 10. Switch to List view -> keyboard Alt+ArrowDown reordering persists across reload
 await page.getByRole('tab',{name:'List',exact:true}).click();
 const firstHandle=page.locator(`.learning-task[data-learning-task-id="${t1Id}"] .learning-drag-handle`);
 await firstHandle.focus();
 await page.keyboard.press('Alt+ArrowDown');
 await expect(page.locator('.learning-task').nth(0)).toHaveAttribute('data-learning-task-id',String(t2Id));
 await expect(page.locator('.learning-task').nth(1)).toHaveAttribute('data-learning-task-id',String(t1Id));

 await page.reload();
 await pathSelect.selectOption(String(createdPath.id));
 await page.getByRole('tab',{name:'List',exact:true}).click();
 await expect(page.locator('.learning-task').nth(0)).toHaveAttribute('data-learning-task-id',String(t2Id));

 // 11. Cmd+K Global Search jump from Today directly into Watch Mode with auto-loaded video
 await nav.getByRole('button',{name:'Today',exact:true}).click();
 await page.getByRole('button',{name:'Search (⌘K)'}).click();
 const dialog=page.getByRole('dialog',{name:'Global search'});
 await dialog.getByRole('searchbox').fill('Build the GPT Tokenizer');
 const learningHit=dialog.locator('.command-palette-item[data-result-kind="learning_task"]').first();
 await expect(learningHit).toBeVisible();
 await learningHit.click();
 await expect(dialog).toHaveCount(0);
 await expect(nav.getByRole('button',{name:'Learn',exact:true})).toHaveAttribute('aria-current','page');
 await expect(page.getByRole('tab',{name:'Continuous Learning',exact:true})).toHaveAttribute('aria-selected','true');
 await expect(page.locator('main.learning-page')).toHaveAttribute('data-workspace-mode','watch');
 await expect(page.getByTestId('learning-theater-title')).toHaveText('Build the GPT Tokenizer');
 await expect(page.locator('.learning-locked-stage-card')).toContainText('Build GPT from scratch');

 // 12. Return to Map, delete a task in List view, and delete the custom learning path via Path Settings
 await page.getByRole('button',{name:'← Map',exact:true}).click();
 await expect(page.locator('main.learning-page')).toHaveAttribute('data-workspace-mode','overview');
 await pathSelect.selectOption(String(createdPath.id));
 await page.getByRole('tab',{name:'List',exact:true}).click();
 const gpuRow=page.locator('.learning-task',{hasText:'GPU Architecture Companion'});
 await gpuRow.getByRole('button',{name:/Delete GPU Architecture Companion/}).click();
 await gpuRow.getByRole('button',{name:'Confirm delete',exact:true}).click();
 await expect(page.locator('.learning-task',{hasText:'GPU Architecture Companion'})).toHaveCount(0);

 await page.getByRole('button',{name:'Path settings',exact:true}).click();
 const delSettings=page.getByRole('dialog',{name:'Path settings'});
 await delSettings.getByRole('button',{name:/Delete path Neural Systems Studio/}).click();
 await delSettings.getByRole('button',{name:'Confirm delete',exact:true}).click();
 await expect(pathSelect.locator('option',{hasText:'Neural Systems Studio'})).toHaveCount(0);
});

test('Fitness 12-week consistency heatmap renders aligned non-overlapping week date range headers at 1280px and 1440px',async({page})=>{
 await page.goto('/');
 await openStudioView(page,'Life','Fitness');
 const heatmap=page.getByRole('region',{name:'12-week consistency heatmap'});
 await expect(heatmap).toBeVisible();
 await expect(heatmap.locator('.fit-heat-tile')).toHaveCount(84);
 await expect(heatmap.locator('.fit-heatmap-week-label')).toHaveCount(12);

 for (const vp of [{width:1280,height:800},{width:1440,height:900}]) {
  await page.setViewportSize(vp);
  const cols=await heatmap.locator('.fit-heatmap-week-col').evaluateAll(nodes=>nodes.map(col=>{
   const label=col.querySelector('.fit-heatmap-week-label') as HTMLElement;
   const firstTile=col.querySelector('.fit-heat-tile') as HTMLElement;
   const lr=label.getBoundingClientRect();
   const tr=firstTile.getBoundingClientRect();
   return {
    text:(label.textContent || '').trim(),
    ariaLabel:label.getAttribute('aria-label') || '',
    left:lr.left,
    right:lr.right,
    bottom:lr.bottom,
    tileLeft:tr.left,
    tileRight:tr.right,
    tileTop:tr.top,
    scrollWidth:label.scrollWidth,
    clientWidth:label.clientWidth,
   };
  }));
  expect(cols).toHaveLength(12);
  for (let i=0;i<cols.length;i++) {
   const c=cols[i];
   expect(c.text.length).toBeGreaterThan(0);
   expect(c.text).toMatch(/^[A-Z][a-z]{2} \d{1,2}–(?:[A-Z][a-z]{2} )?\d{1,2}$/);
   expect(c.ariaLabel).toMatch(/^Week of /);
   expect(c.bottom).toBeLessThanOrEqual(c.tileTop+1);
   expect(Math.abs(c.left-c.tileLeft)).toBeLessThanOrEqual(2);
   expect(Math.abs(c.right-c.tileRight)).toBeLessThanOrEqual(2);
   expect(c.scrollWidth).toBeLessThanOrEqual(c.clientWidth+1);
   if (i>0) {
    expect(c.left).toBeGreaterThanOrEqual(cols[i-1].right-0.5);
   }
  }
 }
});

test('Fitness Training Trends supports Prev/Next/Latest week navigation and renders measured plus avg-HR estimated Zones',async({page})=>{
 const shiftIso=(iso:string,days:number)=>{
  const d=new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
 };

 await page.goto('/');
 const tz=await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York');
 const initRes=await page.request.get('/api/fitness/week',{headers:{'X-Timezone':tz}});
 expect(initRes.ok()).toBeTruthy();
 const initData=await initRes.json();
 const currentWeek:string=initData.week;

 const wk10Ago=shiftIso(currentWeek,-70);
 const wk9Ago=shiftIso(currentWeek,-63);
 const wk2Ago=shiftIso(currentWeek,-14);
 const wk1Ago=shiftIso(currentWeek,-7);

 const d10=shiftIso(wk10Ago,1);
 const d9=shiftIso(wk9Ago,2);
 const d2=shiftIso(wk2Ago,1);
 const d1=shiftIso(wk1Ago,1);
 const seededDates=[d10,d9,d2,d1];

 try {
  const seeds=[
   {
    date:d10,
    data:{
     id:`${d10}-bike-1`,
     sport:'bike',
     title:'Historical Aerobic Ride',
     duration_min:55,
     avg_hr:118,
    },
   },
   {
    date:d9,
    data:{
     id:`${d9}-run-1`,
     sport:'run',
     title:'Historical Tempo Run',
     duration_min:42,
     distance_mi:5.0,
     avg_hr:154,
    },
   },
   {
    date:d2,
    data:{
     id:`${d2}-bike-1`,
     sport:'bike',
     title:'Recent HR-Only Ride',
     duration_min:60,
     avg_hr:122,
    },
   },
   {
    date:d1,
    data:{
     id:`${d1}-bike-1`,
     sport:'bike',
     title:'Recent Measured Zone Ride',
     intensity:'z1-2',
     intensity_basis:'reported',
     duration_min:50,
     avg_hr:114,
     zone_1_2_min:44,
     zone_3_5_min:4,
    },
   },
  ];
  for (const s of seeds) {
   const r=await page.request.post(`/api/fitness/day/${s.date}/workouts`,{
    headers:{'X-Timezone':tz},
    data:s.data,
   });
   expect(r.ok()).toBeTruthy();
  }

  await openStudioView(page,'Life','Fitness');
  const trends=page.getByRole('region',{name:'Training trends'});
  await expect(trends).toBeVisible();

  const nav=trends.getByRole('group',{name:'Training trends week navigation'});
  const prevBtn=nav.getByRole('button',{name:'Previous trend week'});
  const nextBtn=nav.getByRole('button',{name:'Next trend week'});
  const latestBtn=nav.getByRole('button',{name:'Jump to latest trend weeks'});
  const rangeEl=nav.locator('.fit-trend-range');

  await expect(prevBtn).toBeEnabled();
  await expect(nextBtn).toBeDisabled();
  await expect(latestBtn).toHaveCount(0);

  const initialRange=(await rangeEl.textContent())?.trim() || '';
  const readVisibleWeeks=()=>trends.locator('.fit-bar-column').evaluateAll(els=>els.map(el=>el.getAttribute('data-week-start')));
  const initialWeeks=await readVisibleWeeks();
  expect(initialWeeks).toHaveLength(8);
  expect(initialWeeks[7]).toBe(currentWeek);

  // Shift backward 2 weeks -> range updates, Next enables, Latest appears
  await prevBtn.click();
  await prevBtn.click();
  const shiftedBackRange=(await rangeEl.textContent())?.trim() || '';
  expect(shiftedBackRange).not.toBe(initialRange);
  await expect(nextBtn).toBeEnabled();
  await expect(latestBtn).toBeVisible();
  const shiftedBackWeeks=await readVisibleWeeks();
  expect(shiftedBackWeeks[7]).toBe(wk2Ago);

  // Shift forward 1 week -> lands on wk1Ago
  await nextBtn.click();
  const shiftedForwardWeeks=await readVisibleWeeks();
  expect(shiftedForwardWeeks[7]).toBe(wk1Ago);

  // Latest snaps back to the initial latest window
  await latestBtn.click();
  await expect(rangeEl).toHaveText(initialRange);
  await expect(nextBtn).toBeDisabled();
  await expect(latestBtn).toHaveCount(0);

  // Switch to Zones -> both measured week and avg-HR estimated week render cleanly
  await trends.getByRole('group',{name:'Trend metric'}).getByRole('button',{name:'Zones'}).click();
  await expect(trends.locator('.fit-zones-legend')).toContainText('Z1–2 measured');
  await expect(trends.locator('.fit-zones-legend')).toContainText('Z1–2 est.');

  const measuredBar=trends.locator(`.fit-bar-column[data-week-start="${wk1Ago}"]`);
  await expect(measuredBar).toHaveAttribute('data-zones-estimated','false');
  await expect(measuredBar.locator('.fit-bar-label')).toHaveText('48m');
  await expect(measuredBar.locator('.fit-bar-seg-z12:not(.is-estimated)')).toHaveCount(1);
  await expect(measuredBar.locator('.fit-bar-seg-z35:not(.is-estimated)')).toHaveCount(1);

  const estRecentBar=trends.locator(`.fit-bar-column[data-week-start="${wk2Ago}"]`);
  await expect(estRecentBar).toHaveAttribute('data-zones-estimated','true');
  await expect(estRecentBar.locator('.fit-bar-label')).toHaveText('~60m');
  await expect(estRecentBar.locator('.fit-bar-seg-z12.is-estimated')).toHaveCount(1);

  await estRecentBar.hover();
  const detail=trends.locator('.fit-zones-detail');
  await expect(detail).toContainText('Est.');
  await expect(detail).toContainText('Avg HR 122 bpm');

  // Slide back to the 10-week-ago window and verify both Z1-2 and Z3-5 estimated bars populate
  await prevBtn.click();
  await prevBtn.click();
  await prevBtn.click();
  const estZ12Old=trends.locator(`.fit-bar-column[data-week-start="${wk10Ago}"]`);
  const estZ35Old=trends.locator(`.fit-bar-column[data-week-start="${wk9Ago}"]`);
  await expect(estZ12Old).toHaveAttribute('data-zones-estimated','true');
  await expect(estZ12Old.locator('.fit-bar-label')).toHaveText('~55m');
  await expect(estZ12Old.locator('.fit-bar-seg-z12.is-estimated')).toHaveCount(1);

  await expect(estZ35Old).toHaveAttribute('data-zones-estimated','true');
  await expect(estZ35Old.locator('.fit-bar-label')).toHaveText('~42m');
  await expect(estZ35Old.locator('.fit-bar-seg-z35.is-estimated')).toHaveCount(1);
  await estZ35Old.focus();
  await expect(detail).toContainText('Avg HR 154 bpm');
 } finally {
  for (const d of seededDates) {
   await page.request.delete(`/api/fitness/day/${d}`);
  }
 }
});

test('Today Schedule card renders deterministic events, Next Up, open focus blocks, calendar toggle persistence, 14-day lookahead, and Cmd+K jump',async({browser})=>{
 // Pick a real IANA Etc/GMT timezone where local time is guaranteed to be 10:00–10:59 AM
 // regardless of when CI executes, so Morning Standup is past, Architecture Review is Next Up,
 // and afternoon Free Focus Blocks are always open.
 const utcHour=new Date().getUTCHours();
 const offsetHours=((((10-utcHour+11)%24)+24)%24)-11; // integer in [-11, 12]
 const tz=offsetHours===0?'Etc/GMT':offsetHours>0?`Etc/GMT-${offsetHours}`:`Etc/GMT+${-offsetHours}`;

 const context=await browser.newContext({timezoneId:tz});
 const page=await context.newPage();
 const consoleErrors:string[]=[];
 const pageErrors:string[]=[];
 page.on('console',msg=>{if(msg.type()==='error')consoleErrors.push(msg.text());});
 page.on('pageerror',err=>pageErrors.push(err.message));

 try {
  // Ensure clean default calendar settings before asserting
  await page.request.put('/api/calendar/settings',{
   headers:{'X-Timezone':tz},
   data:{disabled_calendars:[],auto_sync_enabled:true,ics_feeds:[]},
  });

  await page.goto('/');
  const card=page.getByRole('region',{name:"Today's schedule"});
  await expect(card).toBeVisible();
  await expect(card.getByRole('heading',{name:'Schedule',exact:true})).toBeVisible();

  // Next Up banner highlights Architecture Review (11:30–12:30)
  const nextUp=card.getByTestId('schedule-next-up');
  await expect(nextUp).toBeVisible();
  await expect(nextUp).toContainText('Next up');
  await expect(nextUp).toContainText('Architecture Review');

  // All-day chip + timed timeline rows (past standup muted)
  await expect(card.locator('.schedule-allday-chip')).toContainText('Winter Reading Day');
  const timeline=card.locator('.schedule-timeline .schedule-event-row');
  await expect(timeline).toHaveCount(3);
  await expect(timeline.nth(0)).toHaveClass(/is-past/);
  await expect(timeline.nth(0)).toContainText('Morning Standup');
  await expect(timeline.nth(1)).toContainText('Architecture Review');
  await expect(timeline.nth(2)).toContainText('Evening Tempo Prep');

  // Open Focus Windows strip shows afternoon focus windows (12:30–3:00 PM & 4:00–9:00 PM)
  const focusStrip=card.locator('.schedule-focus-strip');
  await expect(focusStrip).toBeVisible();
  await expect(focusStrip).toContainText('2h 30m');
  await expect(focusStrip).toContainText('5h');

  // Collapsible Next 14 Days lookahead expands and shows Mentor Coffee Chat & Linear Algebra Seminar
  const upcomingToggle=card.getByRole('button',{name:/Next 14 days/});
  await expect(upcomingToggle).toHaveAttribute('aria-expanded','false');
  await upcomingToggle.click();
  await expect(upcomingToggle).toHaveAttribute('aria-expanded','true');
  const upcomingGrid=card.getByRole('region',{name:'Upcoming 14 days'});
  await expect(upcomingGrid.locator('.schedule-upcoming-day')).toHaveCount(14);
  await expect(upcomingGrid).toContainText('Mentor Coffee Chat');
  await expect(upcomingGrid).toContainText('Linear Algebra Seminar');

  // Settings popover: hide Holidays calendar and verify persistence across full page reload
  await card.getByRole('button',{name:'Schedule settings'}).click();
  const settingsRegion=card.getByRole('region',{name:'Schedule settings'});
  await expect(settingsRegion).toBeVisible();
  const holidaysCheckbox=settingsRegion.getByLabel('Holidays');
  await expect(holidaysCheckbox).toBeChecked();
  await holidaysCheckbox.uncheck();
  await expect(card.locator('.schedule-allday-chip')).toHaveCount(0);

  // Refresh button works cleanly without errors
  await card.getByRole('button',{name:'Refresh schedule'}).click();
  await expect(card.locator('.schedule-allday-chip')).toHaveCount(0);

  // Reload and confirm Holidays remains hidden
  await page.reload();
  const reloadedCard=page.getByRole('region',{name:"Today's schedule"});
  await expect(reloadedCard).toBeVisible();
  await expect(reloadedCard.locator('.schedule-allday-chip')).toHaveCount(0);
  await expect(reloadedCard.locator('.schedule-timeline .schedule-event-row')).toHaveCount(3);

  // Cmd+K Global Search finds cached calendar event and jumps back to Today schedule
  await openStudioView(page,'Learn','Courses');
  await page.getByRole('button',{name:'Search (⌘K)'}).click();
  const dialog=page.getByRole('dialog',{name:'Global search'});
  await dialog.getByRole('searchbox').fill('Architecture Review');
  const calOption=dialog.locator('[data-result-kind="calendar_event"]').first();
  await expect(calOption).toBeVisible();
  await calOption.click();
  await expect(page.getByRole('region',{name:"Today's schedule"})).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
 } finally {
  // Restore clean default calendar settings for any subsequent tests
  await page.request.put('/api/calendar/settings',{
   headers:{'X-Timezone':tz},
   data:{disabled_calendars:[],auto_sync_enabled:true,ics_feeds:[]},
  });
  await context.close();
 }
});
