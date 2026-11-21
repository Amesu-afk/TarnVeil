from pathlib import Path
s=Path(__file__).resolve().parent;a=(s/'serve-delay-pair.mjs').read_text(encoding='utf-8')
def replace(old,new):
 global a
 assert a.count(old)==1,old
 a=a.replace(old,new)
replace('[corpusArg,id,outArg]=','[corpusArg,id,outArg,branch]=')
replace('const config={corpus,id};','const config={corpus,id,branch};')
a=a.replace('delay-pair-browser.mjs','delay-single-browser.mjs').replace('Paired echo-delay validation','Serial echo-delay validation').replace('Run paired capture','Run serial capture')
replace("const labels=['baseline-fast','candidate-fast','smartnet-baseline','smartnet-candidate','mic-input','render-reference','near-target','baseline-removed','candidate-removed']","const labels=['fast','smartnet','mic-input','render-reference','near-target','removed']")
replace('channels!==9','channels!==6');replace('c<9;c++','c<6;c++')
(s/'serve-delay-single.mjs').write_text(a,encoding='utf-8')
