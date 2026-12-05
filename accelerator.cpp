#include <stdint.h>
#include <stddef.h>
static uint32_t rotl32(uint32_t x,uint32_t n){n&=31u;return n?(uint32_t)((x<<n)|(x>>(32u-n))):x;}
static void arx_half(uint32_t &w0,uint32_t &w1,uint32_t &w2,uint32_t &w3,uint32_t rc1,uint32_t rc2){w0=(uint32_t)(w0+w1+rc1);w3=rotl32(w3^w0,16u);w2=(uint32_t)(w2+w3+rc2);w1=rotl32(w1^w2,12u);}
static void stream_block(uint32_t W0,uint32_t W1,uint32_t W2,uint32_t W3,uint32_t block,uint32_t A1,uint32_t A2,uint32_t B1,uint32_t B2,uint8_t out[16]){
uint32_t w0=W0,w1=W1,w2=(uint32_t)(W2+(uint64_t)block*65579ull),w3=W3;
arx_half(w0,w1,w2,w3,A1,A2);arx_half(w0,w1,w2,w3,B1,B2);
const uint32_t words[4]={w0,w1,w2,w3};for(uint32_t i=0;i<4;++i){out[i*4]=(uint8_t)words[i];out[i*4+1]=(uint8_t)(words[i]>>8);out[i*4+2]=(uint8_t)(words[i]>>16);out[i*4+3]=(uint8_t)(words[i]>>24);}
}
static uint32_t encode_payload(const uint8_t *input,uint32_t length,const uint32_t *pads,const uint8_t *alphabet,uint32_t alphabet_len,const uint8_t *sbox,const uint32_t *config,uint32_t start_index,uint32_t prev,uint8_t *output){
const uint32_t W0=config[0],W1=config[1],W2=config[2],W3=config[3],dseed=config[4],keyA=config[5],keyB=config[6],A1=config[7],A2=config[8],B1=config[9],B2=config[10];uint32_t cached_block=0xffffffffu;uint8_t ks[16];
for(uint32_t j=0;j<length;++j){const uint32_t index=start_index+j,p1=index+1u,p251=p1%251u;const uint32_t mm=(keyA+((p1%65536u)*31u)%256u+(((p251*p251)%251u)*keyB)%251u)%256u;const uint32_t d=(input[j]+mm+prev)%256u;prev=(prev+d*31u+p251*17u+dseed*7u)%65537u;const uint32_t block=index/16u;if(block!=cached_block){stream_block(W0,W1,W2,W3,block,A1,A2,B1,B2,ks);cached_block=block;}const uint32_t shifted=(d+ks[index%16u])%256u,enc=sbox[shifted],max_pad=(94u*94u-1u-enc)/256u,packed=enc+(pads[j]%(max_pad+1u))*256u,hi=packed/94u,lo=packed%94u;if(hi>=alphabet_len||lo>=alphabet_len)return 0xffffffffu;output[j*2u]=alphabet[hi];output[j*2u+1u]=alphabet[lo];}
return prev;
}
#if defined(__wasm32__)
static uint32_t heap_top=131072u;
extern "C" __attribute__((visibility("default"))) uint32_t tdev_alloc(uint32_t size){const uint32_t aligned=(size+7u)&~7u,ptr=heap_top;if(aligned>0xffffffffu-ptr)return 0u;const uint32_t required=ptr+aligned,current_bytes=(uint32_t)__builtin_wasm_memory_size(0)*65536u;if(required>current_bytes){const uint32_t pages=(required-current_bytes+65535u)/65536u;if(__builtin_wasm_memory_grow(0,pages)==(size_t)-1)return 0u;}heap_top=required;return ptr;}
extern "C" __attribute__((visibility("default"))) void tdev_reset(){heap_top=131072u;}
extern "C" __attribute__((visibility("default"))) uint32_t tdev_encode(uint32_t input_ptr,uint32_t length,uint32_t pads_ptr,uint32_t alphabet_ptr,uint32_t alphabet_len,uint32_t sbox_ptr,uint32_t config_ptr,uint32_t start_index,uint32_t prev,uint32_t output_ptr){return encode_payload((const uint8_t *)(uintptr_t)input_ptr,length,(const uint32_t *)(uintptr_t)pads_ptr,(const uint8_t *)(uintptr_t)alphabet_ptr,alphabet_len,(const uint8_t *)(uintptr_t)sbox_ptr,(const uint32_t *)(uintptr_t)config_ptr,start_index,prev,(uint8_t *)(uintptr_t)output_ptr);}
#else
#include <iostream>
#include <vector>
static bool read_exact(uint8_t *dst,size_t size){std::cin.read((char *)dst,(std::streamsize)size);return (size_t)std::cin.gcount()==size;}
static uint32_t read_u32_le(const uint8_t *p){return (uint32_t)p[0]|((uint32_t)p[1]<<8)|((uint32_t)p[2]<<16)|((uint32_t)p[3]<<24);}
int main(){uint8_t header[12];if(!read_exact(header,sizeof(header))||header[0]!='T'||header[1]!='D'||header[2]!='V'||header[3]!='1')return 2;const uint32_t length=read_u32_le(header+4),alphabet_len=read_u32_le(header+8);if(length>64u*1024u*1024u||alphabet_len!=94u)return 3;
std::vector<uint8_t> input(length),alphabet(alphabet_len),sbox(256),output((size_t)length*2u);std::vector<uint32_t> pads(length);uint8_t config_bytes[44];uint32_t config[11];
if(!read_exact(input.data(),input.size())||!read_exact((uint8_t *)pads.data(),pads.size()*sizeof(uint32_t))||!read_exact(alphabet.data(),alphabet.size())||!read_exact(sbox.data(),sbox.size())||!read_exact(config_bytes,sizeof(config_bytes)))return 2;
for(uint32_t i=0;i<11;++i)config[i]=read_u32_le(config_bytes+i*4u);const uint32_t final_prev=encode_payload(input.data(),length,pads.data(),alphabet.data(),alphabet_len,sbox.data(),config,0u,config[4],output.data());if(final_prev==0xffffffffu)return 4;std::cout.write((const char *)output.data(),(std::streamsize)output.size());return std::cout.good()?0:5;}
#endif
